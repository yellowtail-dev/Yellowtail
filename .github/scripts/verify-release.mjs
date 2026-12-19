import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { createServer } from 'vite'

const read = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
const check = (ok, message) => {
  if (!ok) throw new Error(message)
}
const pkg = JSON.parse(read('package.json'))
const lock = JSON.parse(read('package-lock.json'))
const readme = read('README.md')
const license = read('LICENSE')
const notice = read('public/NOTICE.md')

check(pkg.version === lock.version && pkg.version === lock.packages[''].version,
  'Package versions disagree')
if (process.argv.includes('--release')) {
  check(process.env.RELEASE_TAG === 'v' + pkg.version && pkg.version !== '0.0.0',
    'Expected a release tag matching a non-placeholder package version')
}

// Canonical Apache-2.0 text from https://www.apache.org/licenses/LICENSE-2.0.txt
check(pkg.license === 'Apache-2.0' && lock.packages[''].license === pkg.license &&
  createHash('sha256').update(license).digest('hex') ===
    'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30' &&
  readme.includes('[Apache License 2.0](LICENSE)') &&
  notice.includes('Apache License 2.0') && notice.includes('Copyright 2026 tk-adachi'),
  'Check Apache-2.0 license and attribution')
check(read('dist/LICENSE') === license && read('dist/NOTICE.md') === notice,
  'Distribution license or notice differs from source')
const thirdParty = read('dist/THIRD_PARTY_NOTICES.md')
for (const name of ['react', 'react-dom', 'react-data-grid', 'scheduler', 'lucide-react']) {
  const version = lock.packages['node_modules/' + name].version
  check(thirdParty.includes('## ' + name + ' - ' + version + ' '), 'Missing dependency notice: ' + name)
}
check(thirdParty.includes('Feather') && thirdParty.includes('ISC License') &&
  thirdParty.includes('Permission is hereby granted'), 'Missing third-party license text')

const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean))
for (const [, target] of readme.matchAll(/\]\(([^)\s]+)\)/g)) {
  if (/^(https?:|#)/.test(target)) continue
  check(tracked.has(target.split('#')[0]), 'Broken local README link')
}
const html = read('dist/index.html')
check(html.includes('/assets/') && html.includes('/favicon.svg'), 'Missing app bundle or favicon link')
for (const [, url] of html.matchAll(/(?:src|href)="\/([^"?]+)(?:\?[^"]*)?"/g)) {
  check(statSync('dist/' + url).size > 0, 'Missing or empty distribution asset')
}
for (const icon of JSON.parse(read('dist/manifest.json')).icons) {
  check(statSync('dist' + icon.src.split('?')[0]).size > 0, 'Missing manifest icon')
}

// Keep suspected personal data out of logs, including paths and match excerpts.
const sensitive = /[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|[a-z]:[\\/]+users[\\/]|\/(?:users|home)\/[^/\s]+\/|Thumb::URI\x00|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|github_pat_[a-z0-9_]{20,}|gh[pousr]_[a-z0-9]{30,}/i
const dist = readdirSync('dist', { recursive: true })
  .map(file => 'dist/' + file).filter(file => statSync(file).isFile())
for (const file of [...tracked, ...dist]) {
  check(!sensitive.test(file) && !sensitive.test(readFileSync(file).toString('latin1')),
    'Possible private information in release files. Inspect locally.')
}

// Use the editor's actual parser and writer without opening a network listener.
const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
})
try {
  const { openYtlFile, prepareYtlDownload, newTestSpecTemplateDocument } =
    await vite.ssrLoadModule('/src/adapters/ytl-file.ts')
  const bytes = readFileSync('dist/sample.ytl')
  check(bytes.equals(readFileSync('public/sample.ytl')), 'Unexpected sample in build')
  const open = data => openYtlFile(new File([data], 'sample.ytl'))
  const sample = await open(bytes)
  const headers = newTestSpecTemplateDocument().cellData
  check(sample.cellData.size > headers.size &&
    [...headers].every(([key, value]) => sample.cellData.get(key) === value),
    'Missing sample headers or data')
  const output = prepareYtlDownload(sample)
  const reopened = await open(output.bytes)
  check(bytes.equals(output.bytes) && reopened.cellData.size === sample.cellData.size &&
    [...sample.cellData].every(([key, value]) => reopened.cellData.get(key) === value),
    'Sample did not round-trip')
} finally {
  await vite.close()
}
console.log('Release file checks passed')
