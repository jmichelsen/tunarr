import { container } from '@/container.js';
import type { ServerContext } from '@/ServerContext.js';
import { RemoteStreamToolService } from '@/services/RemoteStreamToolService.js';
import Fastify from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { systemApiRouter } from './systemApi.ts';

type SettingsFile = {
  system: {
    remoteStreamTools?: {
      streamlinkExecutablePath?: string;
      ytDlpExecutablePath?: string;
    };
  };
};

async function buildApp() {
  let settingsFile: SettingsFile = { system: {} };

  const settings = {
    directUpdate: vi.fn((updater: (file: SettingsFile) => SettingsFile) => {
      settingsFile = updater(settingsFile);
      return Promise.resolve();
    }),
  };

  const toolService = {
    detectTools: vi.fn(() => Promise.resolve()),
    getStatus: vi.fn(() => ({
      streamlink: {
        available: true,
        version: '8.6.3',
        path: '/usr/local/bin/streamlink',
        configuredPath:
          settingsFile.system.remoteStreamTools?.streamlinkExecutablePath,
        envOverride: false,
      },
      ytDlp: {
        available: true,
        version: '2026.11.23',
        path: '/usr/local/bin/yt-dlp',
        configuredPath:
          settingsFile.system.remoteStreamTools?.ytDlpExecutablePath,
        envOverride: false,
      },
    })),
  };

  vi.spyOn(container, 'get').mockImplementation((id: unknown) => {
    if (id === RemoteStreamToolService) return toolService;
    throw new Error(`Unexpected container.get(${String(id)})`);
  });

  const app = Fastify()
    .setValidatorCompiler(validatorCompiler)
    .setSerializerCompiler(serializerCompiler)
    .withTypeProvider<ZodTypeProvider>();

  app.decorateRequest('serverCtx', {
    getter: () => ({ settings }) as unknown as ServerContext,
  });

  await app.register(systemApiRouter);
  await app.ready();

  return {
    app,
    settings,
    toolService,
    getSettingsFile: () => settingsFile,
  };
}

describe('systemApi remote-stream-tools routes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('GET /system/remote-stream-tools returns current status', async () => {
    const { app, toolService } = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: '/system/remote-stream-tools',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      streamlink: { available: true, version: '8.6.3' },
      ytDlp: { available: true, version: '2026.11.23' },
    });
    expect(toolService.getStatus).toHaveBeenCalledOnce();
  });

  test('PUT /system/remote-stream-tools rejects "{{" template sequences in streamlink path', async () => {
    const { app, settings, toolService } = await buildApp();
    const res = await app.inject({
      method: 'PUT',
      url: '/system/remote-stream-tools',
      payload: {
        streamlinkExecutablePath: '/usr/bin/{{injected}}',
      },
    });

    expect(res.statusCode).toBe(400);
    expect(settings.directUpdate).not.toHaveBeenCalled();
    expect(toolService.detectTools).not.toHaveBeenCalled();
  });

  test('PUT /system/remote-stream-tools sanitizes paths, updates settings, and re-detects tools', async () => {
    const { app, toolService, getSettingsFile } = await buildApp();
    const res = await app.inject({
      method: 'PUT',
      url: '/system/remote-stream-tools',
      payload: {
        streamlinkExecutablePath: '  /opt/bin/streamlink;rm -rf /  ',
        ytDlpExecutablePath: '/opt/bin/yt-dlp',
      },
    });

    expect(res.statusCode).toBe(200);
    expect(getSettingsFile().system.remoteStreamTools).toEqual({
      streamlinkExecutablePath: '/opt/bin/streamlinkrm -rf /',
      ytDlpExecutablePath: '/opt/bin/yt-dlp',
    });
    expect(toolService.detectTools).toHaveBeenCalledOnce();
  });

  test('PUT /system/remote-stream-tools clears configured paths when set to empty string', async () => {
    const { app, getSettingsFile } = await buildApp();

    await app.inject({
      method: 'PUT',
      url: '/system/remote-stream-tools',
      payload: {
        streamlinkExecutablePath: '/opt/bin/streamlink',
        ytDlpExecutablePath: '/opt/bin/yt-dlp',
      },
    });

    const cleared = await app.inject({
      method: 'PUT',
      url: '/system/remote-stream-tools',
      payload: {
        streamlinkExecutablePath: '',
        ytDlpExecutablePath: '',
      },
    });

    expect(cleared.statusCode).toBe(200);
    expect(getSettingsFile().system.remoteStreamTools).toEqual({});
  });
});
