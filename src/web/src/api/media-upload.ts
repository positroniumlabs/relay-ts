import type { MediaUploadResult } from './types.js';
import { ApiError, request, responseError } from './http.js';

interface ChunkInitResponse {
  upload_id: string;
  filename: string;
  chunk_size: number;
  max_bytes: number;
}

function xhrUpload<T>(
  method: 'POST' | 'PUT',
  url: string,
  body: FormData | Blob,
  headers: Record<string, string>,
  onBytes?: (loaded: number) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.withCredentials = true;
    for (const [key, value] of Object.entries(headers)) {
      xhr.setRequestHeader(key, value);
    }
    if (onBytes) {
      xhr.upload.addEventListener('progress', (event) => {
        if (event.lengthComputable) onBytes(event.loaded);
      });
    }
    xhr.addEventListener('load', () => {
      const data = (() => {
        try {
          return JSON.parse(xhr.responseText || '{}') as unknown;
        } catch {
          return null;
        }
      })();
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data as T);
        return;
      }
      reject(responseError(data, xhr.status));
    });
    xhr.addEventListener('error', () => {
      reject(new ApiError(0, 'network_error', 'Verbindung zum Server fehlgeschlagen.'));
    });
    xhr.addEventListener('abort', () => {
      reject(new ApiError(0, 'aborted', 'Upload abgebrochen.'));
    });
    xhr.send(body);
  });
}

export function uploadMultipart(
  file: File,
  onProgress?: (percent: number, speedBps?: number) => void,
): Promise<MediaUploadResult> {
  const form = new FormData();
  form.append('file', file);
  const startTime = performance.now();
  return xhrUpload<MediaUploadResult>('POST', '/api/media', form, {}, (loaded) => {
    if (!onProgress || file.size <= 0) return;
    const elapsedSec = Math.max(0.1, (performance.now() - startTime) / 1000);
    onProgress(Math.min(100, Math.round((loaded / file.size) * 100)), loaded / elapsedSec);
  });
}

export async function uploadChunked(
  file: File,
  onProgress?: (percent: number, speedBps?: number) => void,
): Promise<MediaUploadResult> {
  const init = await request<ChunkInitResponse>('/api/media/upload/init', {
    method: 'POST',
    body: { filename: file.name, size: file.size },
  });

  const chunkSize = init.chunk_size;
  const totalChunks = Math.ceil(file.size / chunkSize);
  const loadedPerChunk = new Float64Array(totalChunks);
  const startTime = performance.now();

  const reportProgress = (): void => {
    if (!onProgress || file.size <= 0) return;
    let totalLoaded = 0;
    for (let i = 0; i < totalChunks; i += 1) totalLoaded += loadedPerChunk[i]!;
    const percent = Math.min(99, Math.round((totalLoaded / file.size) * 100));
    const elapsedSec = Math.max(0.1, (performance.now() - startTime) / 1000);
    onProgress(percent, totalLoaded / elapsedSec);
  };

  let nextChunkIndex = 0;
  const concurrency = Math.min(4, totalChunks);

  const uploadSingleChunk = async (index: number): Promise<void> => {
    const offset = index * chunkSize;
    const blob = file.slice(offset, Math.min(file.size, offset + chunkSize));
    let attempt = 0;
    while (true) {
      try {
        await xhrUpload(
          'PUT',
          `/api/media/upload/${encodeURIComponent(init.upload_id)}/chunk?offset=${offset}`,
          blob,
          { 'Content-Type': 'application/octet-stream' },
          (loaded) => {
            loadedPerChunk[index] = loaded;
            reportProgress();
          },
        );
        loadedPerChunk[index] = blob.size;
        reportProgress();
        return;
      } catch (error) {
        const retryable = error instanceof ApiError && (error.status === 0 || error.status >= 500);
        if (!retryable || attempt >= 2) throw error;
        attempt += 1;
        loadedPerChunk[index] = 0;
      }
    }
  };

  try {
    const workers = Array.from({ length: concurrency }, async () => {
      while (nextChunkIndex < totalChunks) {
        const index = nextChunkIndex;
        nextChunkIndex += 1;
        await uploadSingleChunk(index);
      }
    });
    await Promise.all(workers);

    const result = await request<MediaUploadResult>(
      `/api/media/upload/${encodeURIComponent(init.upload_id)}/complete`,
      { method: 'POST' },
    );
    onProgress?.(100);
    return result;
  } catch (error) {
    await request(`/api/media/upload/${encodeURIComponent(init.upload_id)}`, {
      method: 'DELETE',
    }).catch(() => undefined);
    throw error;
  }
}
