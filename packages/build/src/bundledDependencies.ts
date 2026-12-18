import { readFile, writeFile } from 'node:fs/promises'

export interface BundledPackage {
  readonly license: string
  readonly name: string
  readonly version: string
}

interface PackageLocation {
  readonly name: string
  readonly packageJsonPath: string
}

const nodeModulesSegment = '/node_modules/'

const normalizePath = (path: string): string => {
  return path.replaceAll('\\', '/')
}

/**
 * Maps a bundled module path to the npm package that contains it, using the
 * last `node_modules/` segment so nested dependencies resolve to themselves.
 */
export const getPackageLocation = (moduleId: string): PackageLocation | undefined => {
  if (moduleId.startsWith('\0')) {
    return undefined
  }
  const path = normalizePath(moduleId).split('?')[0]
  const index = path.lastIndexOf(nodeModulesSegment)
  if (index === -1) {
    return undefined
  }
  const packageDirectoryStart = index + nodeModulesSegment.length
  const segments = path.slice(packageDirectoryStart).split('/')
  const nameSegmentCount = segments[0].startsWith('@') ? 2 : 1
  if (segments.length <= nameSegmentCount) {
    return undefined
  }
  const name = segments.slice(0, nameSegmentCount).join('/')
  const packageJsonPath = `${path.slice(0, packageDirectoryStart)}${name}/package.json`
  return { name, packageJsonPath }
}

const getLicense = (packageJson: any): string => {
  const { license } = packageJson
  if (typeof license === 'string') {
    return license
  }
  if (license && typeof license.type === 'string') {
    return license.type
  }
  return ''
}

const compareStrings = (a: string, b: string): number => {
  if (a < b) {
    return -1
  }
  if (a > b) {
    return 1
  }
  return 0
}

export const getBundledPackages = async (moduleIds: readonly string[]): Promise<readonly BundledPackage[]> => {
  const packageJsonPaths = new Map<string, string>()
  for (const moduleId of moduleIds) {
    const location = getPackageLocation(moduleId)
    if (location) {
      packageJsonPaths.set(location.packageJsonPath, location.name)
    }
  }
  const packages = new Map<string, BundledPackage>()
  for (const [packageJsonPath, expectedName] of packageJsonPaths) {
    const packageJson = JSON.parse(await readFile(packageJsonPath, 'utf8'))
    const name = typeof packageJson.name === 'string' ? packageJson.name : expectedName
    const { version } = packageJson
    if (typeof version !== 'string' || !version) {
      throw new Error(`Bundled package ${name} has no version in ${packageJsonPath}`)
    }
    packages.set(`${name}@${version}`, { name, version, license: getLicense(packageJson) })
  }
  return [...packages.values()].toSorted((a, b) => compareStrings(a.name, b.name) || compareStrings(a.version, b.version))
}

export const getPurl = (name: string, version: string): string => {
  const encodedName = name.startsWith('@') ? `%40${name.slice(1)}` : name
  return `pkg:npm/${encodedName}@${encodeURIComponent(version)}`
}

const getNameParts = (name: string): { readonly group?: string; readonly name: string } => {
  if (name.startsWith('@')) {
    const slashIndex = name.indexOf('/')
    return { group: name.slice(0, slashIndex), name: name.slice(slashIndex + 1) }
  }
  return { name }
}

const getComponent = (type: string, name: string, version: string) => {
  const purl = getPurl(name, version)
  return {
    type,
    'bom-ref': purl,
    ...getNameParts(name),
    version,
    purl,
  }
}

const getLicenses = (license: string) => {
  if (!license) {
    return undefined
  }
  return [{ expression: license }]
}

export interface CreateSbomOptions {
  readonly name: string
  readonly packages: readonly BundledPackage[]
  readonly version: string
}

export const createSbom = ({ name, version, packages }: CreateSbomOptions) => {
  const rootComponent = getComponent('library', name, version)
  const components = packages.map((item) => {
    const licenses = getLicenses(item.license)
    return {
      ...getComponent('library', item.name, item.version),
      ...(licenses ? { licenses } : {}),
    }
  })
  return {
    $schema: 'http://cyclonedx.org/schema/bom-1.6.schema.json',
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    version: 1,
    metadata: {
      component: rootComponent,
      properties: [
        {
          name: 'lvce-editor:sbom:scope',
          value: 'Third-party npm packages inlined into the published worker bundle',
        },
      ],
    },
    components,
    dependencies: [
      {
        ref: rootComponent['bom-ref'],
        dependsOn: components.map((component) => component['bom-ref']),
      },
    ],
  }
}

export interface WriteBundledDependenciesSbomOptions {
  readonly moduleIds: readonly string[]
  readonly name: string
  readonly outFile: string
  readonly version: string
}

export const writeBundledDependenciesSbom = async ({ moduleIds, name, version, outFile }: WriteBundledDependenciesSbomOptions): Promise<void> => {
  const packages = await getBundledPackages(moduleIds)
  const sbom = createSbom({ name, version, packages })
  await writeFile(outFile, JSON.stringify(sbom, null, 2) + '\n')
}
