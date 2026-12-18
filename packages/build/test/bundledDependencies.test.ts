import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { createSbom, getBundledPackages, getPackageLocation, getPurl, writeBundledDependenciesSbom } from '../src/bundledDependencies.ts'

let fixtureRoot = ''

const writePackage = async (directory: string, packageJson: object): Promise<void> => {
  await mkdir(join(directory, 'dist'), { recursive: true })
  await writeFile(join(directory, 'package.json'), JSON.stringify(packageJson))
  await writeFile(join(directory, 'dist', 'index.js'), '')
}

before(async () => {
  fixtureRoot = await mkdtemp(join(tmpdir(), 'bundled-dependencies-'))
  await writePackage(join(fixtureRoot, 'node_modules', 'katex'), { name: 'katex', version: '0.18.10', license: 'MIT' })
  await writePackage(join(fixtureRoot, 'node_modules', '@lvce-editor', 'rpc'), { name: '@lvce-editor/rpc', version: '6.18.0', license: 'MIT' })
  await writePackage(join(fixtureRoot, 'node_modules', 'katex', 'node_modules', 'nested'), {
    name: 'nested',
    version: '1.0.0-beta.1+build.2',
    license: { type: 'Apache-2.0' },
  })
})

after(async () => {
  await rm(fixtureRoot, { recursive: true, force: true })
})

test('getPackageLocation - unscoped package', () => {
  assert.deepEqual(getPackageLocation('/repo/node_modules/katex/dist/katex.mjs'), {
    name: 'katex',
    packageJsonPath: '/repo/node_modules/katex/package.json',
  })
})

test('getPackageLocation - scoped package', () => {
  assert.deepEqual(getPackageLocation('/repo/node_modules/@lvce-editor/rpc/dist/index.js'), {
    name: '@lvce-editor/rpc',
    packageJsonPath: '/repo/node_modules/@lvce-editor/rpc/package.json',
  })
})

test('getPackageLocation - nested package resolves to innermost node_modules', () => {
  assert.deepEqual(getPackageLocation('/repo/node_modules/a/node_modules/b/index.js'), {
    name: 'b',
    packageJsonPath: '/repo/node_modules/a/node_modules/b/package.json',
  })
})

test('getPackageLocation - windows path', () => {
  assert.deepEqual(getPackageLocation(String.raw`C:\repo\node_modules\katex\dist\katex.mjs`), {
    name: 'katex',
    packageJsonPath: 'C:/repo/node_modules/katex/package.json',
  })
})

test('getPackageLocation - ignores source files and virtual modules', () => {
  assert.equal(getPackageLocation('/repo/packages/worker/src/main.ts'), undefined)
  assert.equal(getPackageLocation('\0rollupPluginBabelHelpers.js'), undefined)
})

test('getPurl - encodes scope and version', () => {
  assert.equal(getPurl('katex', '0.18.10'), 'pkg:npm/katex@0.18.10')
  assert.equal(getPurl('@lvce-editor/rpc', '6.18.0'), 'pkg:npm/%40lvce-editor/rpc@6.18.0')
  assert.equal(getPurl('nested', '1.0.0+build'), 'pkg:npm/nested@1.0.0%2Bbuild')
})

test('getBundledPackages - deduplicates and sorts packages', async () => {
  const packages = await getBundledPackages([
    join(fixtureRoot, 'node_modules', 'katex', 'dist', 'index.js'),
    join(fixtureRoot, 'node_modules', 'katex', 'package.json'),
    join(fixtureRoot, 'node_modules', 'katex', 'node_modules', 'nested', 'dist', 'index.js'),
    join(fixtureRoot, 'node_modules', '@lvce-editor', 'rpc', 'dist', 'index.js'),
    join(fixtureRoot, 'src', 'main.ts'),
  ])
  assert.deepEqual(packages, [
    { name: '@lvce-editor/rpc', version: '6.18.0', license: 'MIT' },
    { name: 'katex', version: '0.18.10', license: 'MIT' },
    { name: 'nested', version: '1.0.0-beta.1+build.2', license: 'Apache-2.0' },
  ])
})

test('createSbom - CycloneDX document with purls', () => {
  const sbom = createSbom({
    name: '@lvce-editor/chat-math-worker',
    version: '1.2.0',
    packages: [{ name: 'katex', version: '0.18.10', license: 'MIT' }],
  })
  assert.equal(sbom.bomFormat, 'CycloneDX')
  assert.equal(sbom.specVersion, '1.6')
  assert.deepEqual(sbom.metadata.component, {
    type: 'library',
    'bom-ref': 'pkg:npm/%40lvce-editor/chat-math-worker@1.2.0',
    group: '@lvce-editor',
    name: 'chat-math-worker',
    version: '1.2.0',
    purl: 'pkg:npm/%40lvce-editor/chat-math-worker@1.2.0',
  })
  assert.deepEqual(sbom.components, [
    {
      type: 'library',
      'bom-ref': 'pkg:npm/katex@0.18.10',
      name: 'katex',
      version: '0.18.10',
      purl: 'pkg:npm/katex@0.18.10',
      licenses: [{ expression: 'MIT' }],
    },
  ])
  assert.deepEqual(sbom.dependencies, [{ ref: 'pkg:npm/%40lvce-editor/chat-math-worker@1.2.0', dependsOn: ['pkg:npm/katex@0.18.10'] }])
})

test('writeBundledDependenciesSbom - writes json file', async () => {
  const outFile = join(fixtureRoot, 'bundled-dependencies.cdx.json')
  await writeBundledDependenciesSbom({
    moduleIds: [join(fixtureRoot, 'node_modules', 'katex', 'dist', 'index.js')],
    name: '@lvce-editor/chat-math-worker',
    version: '1.2.0',
    outFile,
  })
  const sbom = JSON.parse(await readFile(outFile, 'utf8'))
  assert.deepEqual(
    sbom.components.map((component: { readonly purl: string }) => component.purl),
    ['pkg:npm/katex@0.18.10'],
  )
})

test('getBundledPackages - rejects packages without version', async () => {
  const directory = join(fixtureRoot, 'node_modules', 'no-version')
  await writePackage(directory, { name: 'no-version' })
  await assert.rejects(getBundledPackages([join(directory, 'dist', 'index.js')]), /Bundled package no-version has no version/)
})
