import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/core/config/schema.js';
import { SettingsService } from '../src/core/store/settings-service.js';
import { writeYamlFile } from '../src/utils/fs.js';
import { NODE_CATALOG } from '../src/web/src/components/automations/node-catalog.js';

function extractCssVarNames(cssBlock: string): Set<string> {
  const names = new Set<string>();
  const re = /(--[a-z0-9-]+)\s*:/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(cssBlock)) !== null) {
    names.add(match[1]!);
  }
  return names;
}

describe('Automations node catalog semantics (#99)', () => {
  const tokensCss = readFileSync(resolve(process.cwd(), 'src/web/src/styles/tokens.css'), 'utf8');
  const lightStart = tokensCss.indexOf("[data-theme='light']");
  const darkVars = extractCssVarNames(tokensCss.slice(0, lightStart));
  const lightVars = extractCssVarNames(tokensCss.slice(lightStart));

  it('references only tokens defined in both dark and light themes of tokens.css', () => {
    expect(NODE_CATALOG.length).toBeGreaterThanOrEqual(22);
    for (const def of NODE_CATALOG) {
      for (const field of [def.color, def.softColor]) {
        const match = /^var\((--[a-z0-9-]+)\)$/i.exec(field);
        expect(match, `Invalid CSS var format for ${def.type}: ${field}`).not.toBeNull();
        const varName = match![1]!;
        expect(darkVars.has(varName), `Missing dark token ${varName} for ${def.type}`).toBe(true);
        expect(lightVars.has(varName), `Missing light token ${varName} for ${def.type}`).toBe(true);
      }
      expect(def.domainBadge.trim().length).toBeGreaterThan(0);
      expect(['Trigger', 'Logik', 'Aktion']).toContain(def.categoryLabel);
    }
  });

  it('gives every trigger and every flow node a unique semantic color token', () => {
    const triggers = NODE_CATALOG.filter((n) => n.category === 'trigger');
    const triggerColors = triggers.map((n) => n.color);
    expect(new Set(triggerColors).size).toBe(triggers.length);

    const flows = NODE_CATALOG.filter((n) => n.category === 'flow');
    const flowColors = flows.map((n) => n.color);
    expect(new Set(flowColors).size).toBe(flows.length);
  });
});

describe('Settings legacy migration (#115)', () => {
  it('migrates legacy pause.disconnect_asset into pause.situations.disconnect.background on reload', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-legacy-pause-'));
    try {
      const yamlPath = join(dir, 'settings.yml');
      const raw = structuredClone(DEFAULT_SETTINGS);
      raw.pause.disconnect_asset = '/data/pause/legacy-dc.png';
      raw.pause.situations.disconnect.background = '';
      writeYamlFile(yamlPath, raw);

      const service = new SettingsService(yamlPath, structuredClone(DEFAULT_SETTINGS), pino({ level: 'silent' }));
      const loaded = service.reload();
      expect(loaded.pause.situations.disconnect.background).toBe('/data/pause/legacy-dc.png');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
