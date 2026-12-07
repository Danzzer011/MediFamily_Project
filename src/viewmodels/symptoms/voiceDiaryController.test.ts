import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { VoiceDiaryController, type VoicePorts } from './voiceDiaryController';

function setup(overrides: Partial<VoicePorts> = {}) {
  const ports = {
    permission: jest.fn(async () => true), start: jest.fn(async () => {}),
    stop: jest.fn(async () => ({ uri: 'cache.m4a', seconds: 10 })),
    discard: jest.fn(), save: jest.fn(async () => ({ uri: 'saved.m4a' })), ...overrides,
  };
  const saved = jest.fn();
  const controller = new VoiceDiaryController(ports, jest.fn(), saved);
  return { ports, saved, controller };
}
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

test('permission denied never starts the microphone', async () => {
  const { controller, ports } = setup({ permission: async () => false });
  await controller.start();
  expect(controller.phase).toBe('ready');
  expect(controller.error).toContain('permission denied');
  expect(ports.start).not.toHaveBeenCalled();
});
test('recording failure returns to a retryable state', async () => {
  const { controller } = setup({ start: async () => { throw new Error('Microphone unavailable'); } });
  await controller.start();
  expect(controller.phase).toBe('ready');
  expect(controller.error).toContain('Microphone unavailable');
});
test('stopping saves once, cleans cache, and permits re-recording', async () => {
  const { controller, ports, saved } = setup();
  await controller.start();
  await controller.start();
  expect(ports.start).toHaveBeenCalledTimes(1);
  await controller.finish();
  await controller.finish();
  expect(ports.save).toHaveBeenCalledTimes(1);
  expect(saved).toHaveBeenCalledWith({ uri: 'saved.m4a' });
  expect(ports.discard).toHaveBeenCalledWith('cache.m4a');
  await controller.start();
  expect(controller.phase).toBe('recording');
  await controller.cancel();
});
test('maximum length automatically stops and saves', async () => {
  const { controller, ports } = setup({ stop: async () => ({ uri: 'cache.m4a', seconds: 120 }) });
  await controller.start();
  await jest.advanceTimersByTimeAsync(120000);
  expect(ports.save).toHaveBeenCalledWith('cache.m4a', 120);
  expect(controller.phase).toBe('ready');
});
test('leaving stops and discards without replacing a saved note', async () => {
  const { controller, ports, saved } = setup();
  await controller.start();
  await controller.cancel();
  await jest.advanceTimersByTimeAsync(120000);
  expect(ports.stop).toHaveBeenCalledTimes(1);
  expect(ports.discard).toHaveBeenCalledWith('cache.m4a');
  expect(ports.save).not.toHaveBeenCalled();
  expect(saved).not.toHaveBeenCalled();
});
test('leaving while permission is pending never starts recording', async () => {
  let resolve!: (allowed: boolean) => void;
  const { controller, ports } = setup({ permission: () => new Promise((r) => { resolve = r; }) });
  const starting = controller.start();
  await controller.cancel();
  resolve(true);
  await starting;
  expect(ports.start).not.toHaveBeenCalled();
  expect(controller.phase).toBe('ready');
});
test('leaving while preparing stops the microphone after preparation completes', async () => {
  let resolve!: () => void;
  const { controller, ports } = setup({ start: () => new Promise<void>((r) => { resolve = r; }) });
  const starting = controller.start();
  await Promise.resolve();
  await controller.cancel();
  resolve();
  await starting;
  expect(ports.stop).toHaveBeenCalledTimes(1);
  expect(ports.save).not.toHaveBeenCalled();
});
test('save failure keeps the old note and allows retry', async () => {
  const { controller, saved, ports } = setup({ save: async () => { throw new Error('offline'); } });
  await controller.start();
  await controller.finish();
  expect(saved).not.toHaveBeenCalled();
  expect(controller.error).toContain('could not be saved');
  expect(ports.discard).toHaveBeenCalled();
  expect(controller.phase).toBe('ready');
});
