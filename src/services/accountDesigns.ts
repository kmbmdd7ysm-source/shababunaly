type Row = Record<string, unknown>;

async function request(userId: string, body?: Row) {
  const response = await fetch('/api/customer-designs', {
    method: body ? 'POST' : 'GET',
    headers: { 'X-Shababuna-Account': userId, 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    cache: 'no-store',
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = (await response.json()) as Row;
  if (!response.ok || result.ok !== true)
    throw new Error(String(result.error || 'design_storage_unavailable'));
  return result;
}

export async function accountDesigns(userId: string): Promise<Row[]> {
  const data = await request(userId);
  if (!Array.isArray(data.designs)) throw new Error('invalid_designs');
  return data.designs as Row[];
}

export async function saveAccountDesign(userId: string, design: Row, name?: string) {
  const { id, version, ...artwork } = design;
  const data = await request(userId, { action: 'save', id, version, name, design: artwork });
  return data.design as Row;
}

export async function manageProof(
  userId: string,
  id: string,
  version: number,
  action: 'share' | 'revoke' | 'remove',
) {
  const data = await request(userId, { id, version, action });
  if (action !== 'share') return '';
  if (!/^shv1_[a-f0-9]{64}$/.test(String(data.token))) throw new Error('invalid_link');
  return window.location.origin + '/design-share/' + String(data.token);
}
