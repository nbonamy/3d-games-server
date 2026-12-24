import { createApp } from './app.mjs'

process.umask(0o077)
const { ARCADE_ORIGIN: origin, ARCADE_STORAGE: dir, ARCADE_SECRET: key } = process.env
if (!dir || !origin || new URL(origin).origin !== origin) throw Error('Missing storage or invalid origin')
const app = createApp({ dir, key, origin, password: process.env.ARCADE_ANALYTICS_PASSWORD })
app.listen(Number(process.env.ARCADE_PORT || 47888), '127.0.0.1')
for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => app.shutdown())
