// Adapt previously published /3d-games/ builds to the dedicated site root.
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function adaptPaths(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name)
    if (entry.isDirectory()) await adaptPaths(file)
    else if (/\.(html|js|css)$/.test(file)) {
      const original = await readFile(file, 'utf8')
      const updated = original.replaceAll('http://127.0.0.1:8787/3d-games/', '/').replaceAll('/3d-games/', '/')
      if (updated !== original) await writeFile(file, updated)
    }
  }
}
