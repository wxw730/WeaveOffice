import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const EXPECTED_UNIVER_VERSION = '0.25.1'
const INVENTORY_START = '<!-- generated-univer-api-inventory:start -->'
const INVENTORY_END = '<!-- generated-univer-api-inventory:end -->'
const PACKAGE_NAMES = [
  'core',
  'data-validation',
  'find-replace',
  'sheets',
  'sheets-data-validation',
  'sheets-data-validation-ui',
  'sheets-conditional-formatting',
  'sheets-conditional-formatting-ui',
  'sheets-ui',
  'sheets-filter',
  'sheets-filter-ui',
  'sheets-find-replace',
  'sheets-formula',
  'sheets-formula-ui',
  'sheets-note',
  'sheets-note-ui',
  'sheets-numfmt',
  'sheets-numfmt-ui',
  'sheets-sort',
  'sheets-sort-ui',
]

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
)
const inventoryPath = path.join(
  repositoryRoot,
  'docs',
  'univer-collaboration-capability-matrix.md',
)

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'))
}

function readPublicCommandNames(packageRoot) {
  const indexPath = path.join(packageRoot, 'lib', 'types', 'index.d.ts')
  const visitedPaths = new Set()
  const names = []

  const readExportedSource = (filePath) => {
    if (visitedPaths.has(filePath)) return
    visitedPaths.add(filePath)

    const source = fs.readFileSync(filePath, 'utf8')
    names.push(
      ...[...source.matchAll(/\b([A-Z]\w*(?:Command|Mutation|Operation))\b/g)]
        .map((match) => match[1])
        .filter(
          (name) =>
            name &&
            !/^I[A-Z]/.test(name) &&
            !name.startsWith('Factory'),
        ),
    )

    for (const match of source.matchAll(/export \* from ['"](\.[^'"]+)['"]/g)) {
      const exportPath = match[1]
      if (!exportPath) continue
      const declarationPath = path.resolve(
        path.dirname(filePath),
        `${exportPath}.d.ts`,
      )
      const exportedFilePath = fs.existsSync(declarationPath)
        ? declarationPath
        : path.resolve(path.dirname(filePath), exportPath, 'index.d.ts')
      readExportedSource(exportedFilePath)
    }
  }

  readExportedSource(indexPath)

  return [...new Set(names)].sort()
}

function readFacadeEventNames(packageRoot) {
  const eventPath = path.join(
    packageRoot,
    'lib',
    'types',
    'facade',
    'f-event.d.ts',
  )

  if (!fs.existsSync(eventPath)) {
    return []
  }

  const source = fs.readFileSync(eventPath, 'utf8')
  const names = [...source.matchAll(/(?:get\s+(\w+)\(\)|readonly\s+(\w+))\s*:/g)]
    .map((match) => match[1] ?? match[2])
    .filter(Boolean)

  return [...new Set(names)].sort()
}

function inspectPackage(packageName) {
  const packageRoot = path.join(
    repositoryRoot,
    'node_modules',
    '@univerjs',
    packageName,
  )
  const packageJson = readJson(path.join(packageRoot, 'package.json'))

  assert.equal(
    packageJson.version,
    EXPECTED_UNIVER_VERSION,
    `@univerjs/${packageName} changed from ${EXPECTED_UNIVER_VERSION}; regenerate and review the collaboration capability matrix.`,
  )

  return {
    packageName,
    commands: readPublicCommandNames(packageRoot),
    events: readFacadeEventNames(packageRoot),
  }
}

function renderNames(names) {
  return names.length === 0 ? '(none)' : names.join('\n')
}

function renderInventory(packages) {
  const commandCount = packages.reduce(
    (total, entry) => total + entry.commands.length,
    0,
  )
  const eventCount = packages.reduce(
    (total, entry) => total + entry.events.length,
    0,
  )
  const sections = packages.map(
    ({ packageName, commands, events }) => `### @univerjs/${packageName}

Commands / mutations / operations (${commands.length}):

\`\`\`text
${renderNames(commands)}
\`\`\`

Facade events (${events.length}):

\`\`\`text
${renderNames(events)}
\`\`\``,
  )

  return `${INVENTORY_START}
Inventory version: Univer OSS ${EXPECTED_UNIVER_VERSION}; ${commandCount} public command-like exports; ${eventCount} facade events.

${sections.join('\n\n')}
${INVENTORY_END}`
}

const packages = PACKAGE_NAMES.map(inspectPackage)
const generatedInventory = renderInventory(packages)

if (process.argv.includes('--write')) {
  const document = fs.readFileSync(inventoryPath, 'utf8')
  const startIndex = document.indexOf(INVENTORY_START)
  const endIndex = document.indexOf(INVENTORY_END)
  assert.notEqual(startIndex, -1, `Missing marker: ${INVENTORY_START}`)
  assert.notEqual(endIndex, -1, `Missing marker: ${INVENTORY_END}`)
  fs.writeFileSync(
    inventoryPath,
    `${document.slice(0, startIndex)}${generatedInventory}${document.slice(endIndex + INVENTORY_END.length)}`,
  )
} else if (process.argv.includes('--print')) {
  process.stdout.write(`${generatedInventory}\n`)
} else {
  const document = fs.readFileSync(inventoryPath, 'utf8')
  const startIndex = document.indexOf(INVENTORY_START)
  const endIndex = document.indexOf(INVENTORY_END)

  assert.notEqual(startIndex, -1, `Missing marker: ${INVENTORY_START}`)
  assert.notEqual(endIndex, -1, `Missing marker: ${INVENTORY_END}`)

  const checkedInInventory = document.slice(
    startIndex,
    endIndex + INVENTORY_END.length,
  )

  assert.equal(
    checkedInInventory,
    generatedInventory,
    'The Univer API inventory is stale. Run `npm run inventory:univer:print`, review the changes, and replace the generated section.',
  )

  console.log(
    `Univer capability inventory verification passed: ${packages.reduce((total, entry) => total + entry.commands.length, 0)} command-like exports and ${packages.reduce((total, entry) => total + entry.events.length, 0)} facade events.`,
  )
}
