export function fail(status, message) {
  throw Object.assign(new Error(message), { status })
}
export function check(ok, field) {
  if (!ok) fail(400, 'Invalid ' + field)
}

export async function body(req, limit) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') fail(415, 'Expected JSON')
  if (Number(req.headers['content-length']) > limit) fail(413, 'Request too large')
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > limit) fail(413, 'Request too large')
    chunks.push(chunk)
  }
  let data
  try { data = JSON.parse(Buffer.concat(chunks).toString()) } catch { fail(400, 'Invalid JSON') }
  check(data && typeof data === 'object' && !Array.isArray(data), 'JSON')
  return data
}
