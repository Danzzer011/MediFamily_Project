import { expect, jest, test } from '@jest/globals';
import { createDriveBackupRepository } from './driveBackupRepository';

const backup = { name: 'synthetic.json', json: JSON.stringify({ notes: 'Synthetic\r\n--medifamily_symptom_backup\r\nمرحبا' }) };
function setup(status = 200, data: unknown = { id: 'file-1' }) {
  const request = jest.fn<typeof fetch>().mockResolvedValue({ ok: status >= 200 && status < 300, status, json: async () => data } as Response);
  return { request, repository: createDriveBackupRepository(request) };
}
test('not signed in never sends a request', async () => {
  const { repository, request } = setup();
  await expect(repository.upload(null, backup)).rejects.toMatchObject({ code: 'auth' });
  expect(request).not.toHaveBeenCalled();
});
test('uploads a named JSON file and returns its ID without sharing it', async () => {
  const { repository, request } = setup();
  expect(await repository.upload('synthetic-token', backup)).toBe('file-1');
  const [url, options] = request.mock.calls[0];
  expect(url).toBe('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id');
  expect(options?.method).toBe('POST');
  expect(options?.headers).toMatchObject({ Authorization: 'Bearer synthetic-token' });
  const body = String(options?.body);
  expect(body).toContain('"name":"synthetic.json"');
  expect(body).toContain(backup.json);
  expect(body).not.toContain('permissions');
  expect(body.split('\r\n--medifamily_symptom_backup')).toHaveLength(3);
});
test('network failure gives a useful offline message', async () => {
  const { request, repository } = setup();
  request.mockRejectedValue(new TypeError('Network request failed'));
  await expect(repository.upload('synthetic-token', backup)).rejects.toMatchObject({ code: 'offline' });
});
test.each([[401, 'auth'], [403, 'not_allowed'], [429, 'unknown'], [500, 'unknown']])('HTTP %s is handled', async (status, code) => {
  const { repository } = setup(Number(status));
  await expect(repository.upload('synthetic-token', backup)).rejects.toMatchObject({ code });
});
test.each([{}, { id: 123 }, null])('rejects a success response without a file ID: %s', async (data) => {
  const { repository } = setup(200, data);
  await expect(repository.upload('synthetic-token', backup)).rejects.toMatchObject({ code: 'unknown' });
});
test('oversize diary is rejected before upload', async () => {
  const { repository, request } = setup();
  await expect(repository.upload('synthetic-token', { name: 'big.json', json: 'x'.repeat(5 * 1024 * 1024) })).rejects.toMatchObject({ code: 'validation' });
  expect(request).not.toHaveBeenCalled();
});
test('an aborted request is reported as cancellation', async () => {
  const { repository, request } = setup();
  const controller = new AbortController();
  controller.abort();
  request.mockRejectedValue(new Error('aborted'));
  await expect(repository.upload('synthetic-token', backup, controller.signal)).rejects.toThrow('Backup cancelled.');
});
