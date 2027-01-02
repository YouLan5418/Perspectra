// Enforce maintained production dependency directions; tests and frozen experiments have separate scopes.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { builtinModules, createRequire } from 'node:module'
import ts from 'typescript'
const launcher = createRequire(new URL('../apps/launcher/package.json', import.meta.url))
const scriptFile = /\.(?:[cm]?[jt]s|[jt]sx|vue)$/u
const root = resolve(process.argv[2] ?? '.')
const errors = []
let checked = 0
const pathOf = file => relative(root, file).replaceAll('\\', '/')
function walk(dir, visit) {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', 'dist-creator', 'dist-editor', 'target', 'assets', '__pycache__'].includes(entry.name))
      continue
    const file = join(dir, entry.name)
    if (entry.isDirectory()) walk(file, visit)
    else if (scriptFile.test(file) || /\.(?:rs|py)$/u.test(file)) visit(file)
  }
}
// Parse source as code. Examples in comments, snippets and Vue templates are not edges.
// This intentionally covers literal modules and direct operations, not arbitrary data flow.
function syntax(file, source) {
  if (!scriptFile.test(file)) {
    // Keep the existing path checks for Rust, Python and package scripts.
    const constructed = [...source.matchAll(/\b(?:join|resolve)\s*\(([^()]*)\)/g)].map(match =>
      [...match[1].matchAll(/['"]([^'"\r\n]+)['"]/g)].map(part => part[1]).join('/'),
    )
    return { imports: [], paths: [source, ...constructed], commits: false }
  }
  const imports = [],
    paths = []
  let commits = false
  function add(literal, typeOnly = false) {
    if (literal && ts.isStringLiteralLike(literal)) imports.push({ specifier: literal.text, typeOnly })
  }
  function visit(node) {
    if (ts.isImportDeclaration(node)) add(node.moduleSpecifier, node.importClause?.isTypeOnly)
    else if (ts.isExportDeclaration(node)) add(node.moduleSpecifier, node.isTypeOnly)
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression, node.isTypeOnly)
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal, true)
    else if (ts.isCallExpression(node)) {
      const target = ts.skipOuterExpressions(node.expression)
      const name = ts.isPropertyAccessExpression(target)
        ? target.name.text
        : ts.isElementAccessExpression(target) && ts.isStringLiteralLike(target.argumentExpression)
          ? target.argumentExpression.text
          : undefined
      const fn = ts.isIdentifier(target) ? target.text : name
      if (target.kind === ts.SyntaxKind.ImportKeyword || fn === 'require') add(node.arguments[0])
      if (name === 'commitRound') commits = true
      if (fn === 'join' || fn === 'resolve')
        paths.push(
          node.arguments
            .filter(ts.isStringLiteralLike)
            .map(part => part.text)
            .join('/'),
        )
    }
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) paths.push(node.text)
    ts.forEachChild(node, visit)
  }
  if (file.endsWith('.vue')) {
    const { descriptor, errors } = launcher('vue/compiler-sfc').parse(source, { filename: file })
    if (errors.length) throw new Error(file + ': ' + String(errors[0]))
    for (const block of [descriptor.script, descriptor.scriptSetup]) {
      if (!block) continue
      if (block.src) imports.push({ specifier: block.src, typeOnly: false })
      visit(ts.createSourceFile(file + '.' + (block.lang || 'js'), block.content, ts.ScriptTarget.Latest))
    }
  } else visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest))
  return { imports, paths, commits }
}
// These are the real entry composition/discovery sites, not arbitrary Host adapters.
const compositions = new Set(
  [
    'official-bundle.ts',
    'official-pack-metadata.ts',
    'memory-composition.ts',
    'cli/worldpack.ts',
    'pack-validation.ts',
    'pack-config.ts',
    'save-preflight.ts',
    'runtime/web-entry.ts',
    'story-share.ts',
    'simulation/simulation.ts',
  ].map(file => 'apps/host/src/' + file),
)
const browserExports = new Set([
  '@perspectra/host/editor/activity-references',
  '@perspectra/host/editor/rpg-cues',
  '@perspectra/host/editor/item-placement',
  '@perspectra/host/editor/operation-tool-guidance',
  '@perspectra/host/play-settings',
  '@perspectra/host/plugin-settings',
  '@perspectra/world-pack/editor-fields',
  '@perspectra/world-pack/editor-config',
  '@perspectra/world-pack/editor-knowledge',
  ...['preset', 'preset-library', 'preset-macros', 'preset-regex', 'prompt-cache'].map(
    name => '@perspectra/providers/chat/' + name,
  ),
])
function check(file) {
  if (/\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/u.test(file)) return
  const path = pathOf(file),
    source = readFileSync(file, 'utf8')
  checked++
  const owner = path.match(/^packages\/([^/]+)\//)?.[1]
  const fail = reason => errors.push(path + ': ' + reason)
  const { imports, paths, commits } = syntax(file, source)
  const literals = paths.join('\n').replaceAll('\\', '/')
  if (/(?:tests\/experiments|experiments\/(?:activity-memory|hindsight-core))\//.test(literals))
    fail('production source depends on an experiment path')
  if (/deepseek-harness-dsh/i.test(literals))
    fail('production source must not reference readonly research repo deepseek-harness-dsh')
  if (/[dD]:\/+worlds\b/.test(literals))
    fail('production source must not reference local read-only playtest directory D:/worlds')
  for (const { specifier, typeOnly } of imports) {
    if (
      /\.(?:ts|mts|cts|tsx)$/.test(file) &&
      specifier.startsWith('.') &&
      !/\.(?:ts|mts|cts|tsx|js|mjs|cjs|jsx|json|vue|css|svg|png|webp|jpg|html|md)$/.test(specifier)
    )
      fail('relative local imports in TypeScript files must include an explicit extension: ' + specifier)
    if (specifier.startsWith('@harness-world/')) fail('obsolete package name: ' + specifier)
    const target = specifier.startsWith('.') ? pathOf(resolve(dirname(file), specifier)) : specifier
    if (owner && target.startsWith('apps/'))
      fail('core must not depend on host adapters; library depends on application: ' + target)
    if (owner === 'sdk' && /^@perspectra\/(?!sdk(?:\/|$))/.test(target))
      fail('plugin SDK contracts must not import implementations: ' + target)
    if (
      owner === 'core' &&
      /^@perspectra\/(?:providers|plugins|memory-core|jev-audit|host|frontend|world-pack)(?:\/|$)/.test(target)
    )
      fail('core must receive its gameplay install from composition')
    if (
      ['providers', 'plugins', 'memory-core'].includes(owner) &&
      /^@perspectra\/core(?:\/|$)/.test(target) &&
      !(owner === 'plugins' && target === '@perspectra/core/interactions')
    )
      fail('implementation must use SDK or explicitly granted pure interfaces')
    if (owner === 'world-pack' && /^@perspectra\/(?:host|providers|memory-core|jev-audit)(?:\/|$)/.test(target))
      fail('static tools depend on runtime composition')
    if (owner === 'frontend' && /^@perspectra\/(?!sdk(?:\/|$)|frontend(?:\/|$))/.test(target))
      fail('frontend depends on Node implementation')
    if (
      !typeOnly &&
      path.startsWith('apps/launcher/src/') &&
      (target.startsWith('node:') ||
        builtinModules.includes(target) ||
        target.startsWith('apps/host/') ||
        target.startsWith('apps/launcher/backend/') ||
        (target.startsWith('@perspectra/') && !browserExports.has(target)))
    )
      fail('Launcher browser must use browser-safe public exports: ' + target)
    if (
      !typeOnly &&
      path.startsWith('apps/host/src/') &&
      !compositions.has(path) &&
      /^@perspectra\/(?:providers|plugins|memory-core|jev-audit)(?:\/|$)/.test(target) &&
      !target.startsWith('@perspectra/providers/chat')
    )
      fail('official implementations must be selected at a Host composition entry: ' + target)
    const targetOwner = target.match(/^packages\/([^/]+)\/src\//)?.[1]
    if (
      targetOwner &&
      targetOwner !== owner &&
      !(file.endsWith('.mjs') && target === 'packages/frontend/src/default-template.ts')
    )
      fail('use @perspectra/' + targetOwner + ' instead of ' + target)
  }
  if (path.startsWith('apps/') && commits) fail('the host commits only through the core execution path')
}
for (const directory of [
  'packages',
  'apps/host/src',
  'apps/launcher/backend',
  'apps/launcher/src',
  'apps/launcher/src-tauri/src',
  'scripts/build',
  'scripts/release',
])
  walk(join(root, directory), check)
walk(join(root, 'tests'), file => {
  if (pathOf(file).startsWith('tests/experiments/')) return
  for (const { specifier } of syntax(file, readFileSync(file, 'utf8')).imports)
    if (specifier.startsWith('.') && pathOf(resolve(dirname(file), specifier)).startsWith('tests/experiments/'))
      errors.push(pathOf(file) + ': regression imports experiment driver; move shared code to tests/support')
})
check(join(root, 'package.json'))
for (const example of ['examples/world-packs', 'examples/public-world']) {
  walk(join(root, example), file => {
    if (!/\/(?:scripts|plugins)\//.test(pathOf(file)) || !scriptFile.test(file)) return
    if (
      syntax(file, readFileSync(file, 'utf8')).imports.some(({ specifier }) =>
        /^(?:@perspectra\/sdk|@deepseek-ai\/cordis)(?:\/|$)/.test(specifier),
      )
    )
      errors.push(pathOf(file) + ': world-pack scripts use author hooks, not the native SDK')
  })
}
if (errors.length) {
  console.error(errors.join('\n'))
  process.exitCode = 1
} else console.log('Host boundaries passed: ' + checked + ' production files.')
