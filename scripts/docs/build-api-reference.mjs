import ts from 'typescript'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { format } from 'prettier'
import { relative, resolve } from 'node:path'

// Generate from the checkout that built the supplied CLI. Use the packaged CLI for its runtime catalog.
const [cli, output] = process.argv.slice(2)
if (!cli || !output) throw Error('Usage: node scripts/docs/build-api-reference.mjs <runtime/worldpack.mjs> <manual.md>')
const read = name => readFileSync(name, 'utf8')
const run = (...args) =>
  JSON.parse(
    execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', cli, ...args], {
      encoding: 'utf8',
      windowsHide: true,
    }),
  )
const version = run('--version')
if (version.version !== JSON.parse(read('package.json')).version) throw Error('CLI and checkout versions differ')
const manual = [read('scripts/release/api-reference.zh-CN.md').replace('{{version}}', version.version)]
const section = (id, heading) => manual.push('\n<a id="' + id + '"></a>\n\n## ' + heading)
const fence = (lang, body) => '\n```' + lang + '\n' + body.trim() + '\n```\n'
const code = s => '`' + s + '`'
const opt = ts.readConfigFile('tsconfig.json', ts.sys.readFile)
const { options } = ts.parseJsonConfigFileContent(opt.config, ts.sys, process.cwd())
const editorDir = 'apps/host/src/editor/'
const runtimeDir = 'apps/host/src/runtime/'
const editor = editorDir + 'commands.ts',
  launcher = 'apps/launcher/backend/core.ts'
const publicEntries = Object.values(options.paths)
  .flat()
  .filter(f => !f.includes('testkit'))
  .map(f => f.replace(/^\.\//, ''))
const dtos = [
  'packages/frontend/src/player-view.ts',
  'packages/frontend/src/stage-preferences.ts',
  'packages/world-pack/src/contracts.ts',
  'packages/world-pack/src/editor-fields.ts',
  'packages/world-pack/src/editor-config.ts',
  'packages/world-pack/src/editor-knowledge.ts',
  'apps/launcher/src/types.ts',
  'apps/launcher/src/core-types.ts',
  'apps/host/src/model-connections.ts',
  'apps/host/src/host-plugin-settings.ts',
  'apps/host/src/authoring-registry.ts',
  'apps/host/src/authoring-report.ts',
  'apps/host/src/gameplay-declarations.ts',
  'apps/host/src/plugin-views.ts',
  'apps/host/src/runtime/creator-capabilities.ts',
  'apps/host/src/play-settings.ts',
  'apps/host/src/simulation/acceptance.ts',
  'apps/host/src/simulation/scenario.ts',
  ...['preset', 'preset-library', 'preset-regex', 'request-inspector'].map(
    s => 'packages/providers/src/chat/' + s + '.ts',
  ),
  ...[
    'http-server',
    'creator-inspection',
    'creator-history',
    'creator-records',
    'pack-frontend',
    'runtime-tuning',
    'launch-arguments',
    'activity-pages',
  ].map(s => runtimeDir + s + '.ts'),
  ...readdirSync(editorDir)
    .filter(s => s.endsWith('.ts') && !s.endsWith('.test.ts'))
    .map(s => editorDir + s),
]
const program = ts.createProgram([...new Set([editor, launcher, ...publicEntries, ...dtos])], {
  ...options,
  noEmit: false,
  declaration: true,
  emitDeclarationOnly: true,
  noEmitOnError: false,
  removeComments: false,
  declarationMap: false,
})
const checker = program.getTypeChecker()
const source = file => {
  const src = program.getSourceFile(resolve(file))
  if (!src) throw Error('Missing API source ' + file)
  return src
}
function find(node, predicate) {
  if (predicate(node)) return node
  return ts.forEachChild(node, child => find(child, predicate))
}
const typeFlags = ts.TypeFormatFlags.NoTruncation
const formatType = (t, at) => checker.typeToString(t, at, typeFlags).replace(/import\("([^"]+)"\)\./g, '')
const rel = path => relative(process.cwd(), path).replaceAll('\\', '/')
const traceFile = f => {
  const name = rel(f.fileName)
  return name.startsWith('apps/') || name.startsWith('packages/')
}
function keyCondition(expr, param, operation) {
  if (!ts.isBinaryExpression(expr)) return undefined
  const { left, right, operatorToken: op } = expr
  if (
    !ts.isPropertyAccessExpression(left) ||
    left.expression.getText() !== param ||
    left.name.text !== 'operation' ||
    !ts.isStringLiteral(right)
  )
    return undefined
  if (op.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) return operation === right.text
  if (op.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken) return operation !== right.text
}
function shape(statements, param, op) {
  const fields = new Set(),
    types = new Set(),
    visited = new Set()
  function visit(node, name, wantReturn) {
    if (ts.isBlock(node)) {
      for (const statement of node.statements) {
        visit(statement, name, wantReturn)
        if (
          ts.isIfStatement(statement) &&
          keyCondition(statement.expression, name, op) === true &&
          ts.isReturnStatement(statement.thenStatement)
        )
          break
      }
      return
    }
    if (ts.isIfStatement(node)) {
      const known = keyCondition(node.expression, name, op)
      if (known !== undefined) {
        if (known) visit(node.thenStatement, name, wantReturn)
        else if (node.elseStatement) visit(node.elseStatement, name, wantReturn)
        return
      }
    }
    if (ts.isPropertyAccessExpression(node) && node.expression.getText() === name) fields.add(node.name.text)
    if (ts.isVariableDeclaration(node) && node.initializer?.getText() === name && ts.isObjectBindingPattern(node.name))
      for (const item of node.name.elements)
        if (!item.dotDotDotToken) fields.add((item.propertyName ?? item.name).getText())
    if (
      ts.isElementAccessExpression(node) &&
      node.expression.getText() === name &&
      ts.isStringLiteral(node.argumentExpression)
    )
      fields.add(node.argumentExpression.text)
    if (ts.isCallExpression(node)) {
      const decl = checker.getResolvedSignature(node)?.declaration
      if (decl && decl.body && traceFile(decl.getSourceFile())) {
        node.arguments.forEach((arg, i) => {
          const p = decl.parameters[i]?.name
          if (arg.getText() !== name || !p || !ts.isIdentifier(p)) return
          const id = decl.getSourceFile().fileName + ':' + decl.pos + ':' + p.text
          if (!visited.has(id)) {
            visited.add(id)
            visit(decl.body, p.text, false)
          }
        })
      }
    }
    if (wantReturn && ts.isReturnStatement(node) && node.expression) {
      const e = node.expression
      const t = checker.getTypeAtLocation(e)
      types.add(e.getText() === 'this.snapshot()' ? 'LauncherSnapshot' : formatType(checker.getAwaitedType(t) ?? t, e))
    }
    ts.forEachChild(node, child => visit(child, name, wantReturn && !ts.isFunctionLike(child)))
  }
  for (const s of statements) visit(s, param, true)
  fields.delete('operation')
  return { fields: [...fields].sort(), result: [...types].join(' | ') }
}
function parseOps(path, expr, param) {
  const sw = find(source(path), n => ts.isSwitchStatement(n) && n.expression.getText() === expr)
  const rows = []
  let labels = []
  for (const clause of sw.caseBlock.clauses) {
    if (!ts.isCaseClause(clause)) continue
    labels.push(clause.expression.text)
    if (clause.statements.length) {
      for (const label of labels) rows.push({ op: label, ...shape(clause.statements, param, label) })
      labels = []
    }
  }
  return rows
}
const cliArgv = source(editorDir + 'cli.ts')
const switches = []
function cliArrays(n) {
  if (
    ts.isCallExpression(n) &&
    ts.isPropertyAccessExpression(n.expression) &&
    n.expression.name.text === 'includes' &&
    ts.isArrayLiteralExpression(n.expression.expression)
  )
    switches.push(new Set(n.expression.expression.elements.map(e => e.text)))
  ts.forEachChild(n, cliArrays)
}
cliArrays(cliArgv)
if (switches.length !== 2) throw Error('Check editor CLI dispatch')
const editorOps = parseOps(editor, 'body.operation', 'body')
const desktopOps = parseOps(launcher, 'request.operation', 'request')
const previewRows = [
  ['interaction-preview', 'activity-page-preview', 'previewInteractions'],
  ['activity-page-preview', 'activity-page-preview', 'previewActivityPage'],
  ['rpg-preview', 'rpg-play', 'previewRpg'],
]
for (const [op, mod, fn] of previewRows) {
  const f = find(source(editorDir + mod + '.ts'), n => ts.isFunctionDeclaration(n) && n.name?.text === fn)
  const p = f.parameters[1].name.text
  editorOps.push({ op, fields: shape(f.body.statements, p, op).fields, result: '{ url: string; started: boolean }' })
}
const descriptions = Object.fromEntries(
  read('scripts/release/api-operations.zh-CN.tsv')
    .trim()
    .split(/\r?\n/)
    .filter(l => l && !l.startsWith('#'))
    .map(l => l.split('\t')),
)
function callerExamples() {
  const examples = new Map()
  const paths = readdirSync('apps/launcher/src', { recursive: true })
    .filter(p => /\.(vue|ts)$/.test(p) && !p.endsWith('.test.ts'))
    .sort()
  for (const path of paths) {
    const file = read('apps/launcher/src/' + path)
    const script = path.endsWith('.vue') ? file.match(/<script\b[^>]*>([\s\S]*?)<\/script>/)?.[1] : file
    if (!script) continue
    const tree = ts.createSourceFile(path, script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    function visit(n) {
      if (
        ts.isCallExpression(n) &&
        n.arguments[0] &&
        ts.isStringLiteral(n.arguments[0]) &&
        n.arguments[1] &&
        ts.isObjectLiteralExpression(n.arguments[1])
      ) {
        const [op, body] = n.arguments
        const callee = n.expression.getText()
        const surface =
          callee === 'editorRequest'
            ? 'editor'
            : callee === 'action' || callee === 'bridge.request'
              ? 'launcher'
              : undefined
        const candidate = body.getText().trim()
        if (
          surface &&
          body.properties.length &&
          candidate.length <= 500 &&
          !/\/\/|https?:|[\u0000-\u0008]/.test(candidate)
        ) {
          const key = surface + '/' + op.text
          if (!examples.has(key) || candidate.length < examples.get(key).length) examples.set(key, candidate)
        }
      }
      ts.forEachChild(n, visit)
    }
    visit(tree)
  }
  return examples
}
const examples = callerExamples()
const desktopLabels = {
  open: '打开当前游戏窗口',
  'preset-save': '保存全局预设和实例选择',
  settings: '更新启动器大字体设置',
  'preset-library-import': '从交换文本导入预设库',
}
async function ops(rows, desktop) {
  for (const { op, fields, result } of rows) {
    if (!descriptions[op]) throw Error('Missing description for ' + op)
    manual.push('### ' + code(op) + ' · ' + ((desktop && desktopLabels[op]) || descriptions[op]))
    const internal = ['apiKeys', 'pluginSecrets']
    const visible = desktop ? fields.filter(f => !internal.includes(f)) : fields
    manual.push('请求字段　' + (visible.length ? visible.map(code).join('、') : '无额外业务字段') + '。')
    if (!desktop) {
      let form = []
      if (switches[0].has(op) || op === 'interaction-preview') form.push('<源目录>')
      if (switches[1].has(op) || ['activity-page-preview', 'rpg-preview'].includes(op))
        form.push('<源目录> <request.json>')
      if (op === 'capabilities') form = ['<源目录> [完整能力标识]']
      if (op === 'export') form = ['<源目录> <新目录>']
      if (form.length)
        manual.push('CLI　' + form.map(args => code('worldpack editor ' + op + ' ' + args)).join(' 或 ') + '。')
    }
    const example = examples.get((desktop ? 'launcher' : 'editor') + '/' + op)
    if (example) manual.push('随包界面构造业务参数的写法（变量取自当前界面状态）' + fence('ts', example))
    const actual = desktop && ['open', 'open-creator', 'editor-open'].includes(op) ? '{ opened: true }' : result
    const declaration = await format('type Result = ' + (actual || 'void'), {
      parser: 'typescript',
      semi: false,
      printWidth: 100,
    })
    manual.push('成功响应' + fence('ts', declaration))
  }
}
section('editor-ops', '7 · 编辑器逐项操作')
manual.push(
  '下列字段是分派器及处理函数从请求对象读取的顶层字段。按分支使用，不能将字段列表全部当作必填。空输入使用 {}。返回结构保留 TypeScript 的可选字段与联合类型，JSON 序列化时 undefined 属性会被省略。base、values、row、graph 等嵌套结构从对应读取操作取得；不要自行补出默认值。',
)
await ops(editorOps, false)
section('launcher-ops', '8 · 启动器逐项操作')
manual.push(
  '下列字段均在 request 内，与 operation 同层。凭据由原生层注入。LauncherSnapshot 代表启动器返回的完整状态，界面契约见附录 CoreSnapshot。open、open-creator、editor-open 列的是桌面调用者实际收到的值。',
)
await ops(desktopOps, true)
section('catalog', '9 · 创作能力、版本和运行配置')
manual.push(
  '以下版本和内置声明由随包工具生成。附带配置示例的功能另列详情。要查看作品选用的内容，请在工程中运行 `editor capability-docs`。',
)
manual.push(fence('json', JSON.stringify(version, null, 2)))
const inventory = run('catalog', 'coverage')
if (inventory.missing.length || inventory.issues.length || inventory.total !== inventory.matched)
  throw Error('Incomplete bundled capability inventory')
manual.push(run('catalog', 'docs').markdown)
manual.push('### 创作配置示例', '以下示例取自 `catalog list`。它只收录带完整配置范例的功能。')
const catalog = run('catalog', 'list')
for (const item of catalog.capabilities) {
  manual.push('### ' + item.title + ' · ' + code(item.id), item.summary)
  manual.push(fence('json', JSON.stringify(run('catalog', 'detail', item.id), null, 2)))
}
manual.push(
  '### 宿主启动与验收输入',
  '`--pack`、`--data-dir` 接目录，`--serial-scheduling` 开启串行调度，`--jev-shadow` 接配置路径，`--play-settings` 和 `--tuning` 接 JSON 字符串且互斥。默认使用 core 记忆。启动器负责配置模型并启动 Host。独立启动时 `PERSPECTRA_ROLE_MODELS` 与 `PERSPECTRA_MODEL_KEYS` 配合使用，`PERSPECTRA_HOST_PLUGINS` 为插件设置 JSON，`PERSPECTRA_READING`、`PERSPECTRA_AUDIO`、`PERSPECTRA_APPEARANCE` 提供显示和音频偏好。使用密钥时避免记录启动环境和完整会话地址。',
  '`accept` 的根对象必须是 `{cases:[…]}`。每例需要唯一 `id`、相对场景路径 `scenario` 和非空去重的断言 ID 数组 `required`。可选 `requiredPlans` 为角色 ID 数组。场景的输入和结果见 LensScenario、LensScenarioResult。验收报告区分 passed、failed、not-run、insufficient。',
)
section('types', '10 · 类型、字段与回调签名')
manual.push(
  '函数声明只描述调用方式。导出自 @perspectra/sdk 及其 contracts 子入口的符号属于原生开发接口。其他模块按用途标出，数据类型用于解释线上的 JSON，内部服务签名只适用于源码集成。发行包提供已编译程序；TypeScript 开发需要相同版本的源码工作区。',
)
const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed })
const seen = new Map()
function emitFile(f, full = false) {
  const path = rel(f.fileName)
  if (seen.has(path) && (!full || seen.get(path))) return
  // The DTO appendix only prints declared types. Dispatchers without any are documented per operation above.
  const isDataType = n => ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)
  if (!full && !f.statements.some(isDataType)) return
  let raw = ''
  program.emit(
    f,
    (_, v) => {
      raw = v
    },
    undefined,
    true,
  )
  if (!raw) throw Error('Cannot generate declarations for ' + path)
  const api = ts.createSourceFile('reference.d.ts', raw, ts.ScriptTarget.Latest, true)
  const decls = api.statements.filter(
    n =>
      !ts.isImportDeclaration(n) &&
      !ts.isExportDeclaration(n) &&
      (isDataType(n) ||
        (full && (n.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) || ts.isModuleDeclaration(n)))),
  )
  if (!decls.length) return
  seen.set(path, full)
  const txt = decls
    .map(n => {
      if (ts.isVariableStatement(n) && n.declarationList.declarations.length === 1) {
        const d = n.declarationList.declarations[0]
        if (
          d.initializer &&
          ts.isStringLiteral(d.initializer) &&
          (d.initializer.text.length > 96 || /[\r\n]/.test(d.initializer.text))
        )
          return 'export declare const ' + d.name.text + ': string'
      }
      return printer.printNode(ts.EmitHint.Unspecified, n, api)
    })
    .join('\n')
  manual.push('#### ' + code(path), fence('ts', txt))
}
function targets(f, walked = new Set()) {
  if (walked.has(f)) return walked
  walked.add(f)
  for (const n of f.statements)
    if (ts.isExportDeclaration(n) && n.moduleSpecifier) {
      const sym = checker.getSymbolAtLocation(n.moduleSpecifier)
      const dest = sym?.declarations?.find(ts.isSourceFile)
      if (dest && traceFile(dest)) targets(dest, walked)
    }
  return walked
}
for (const [name, path] of Object.entries(options.paths).filter(([key]) => key.startsWith('@perspectra/sdk'))) {
  const entry = source(path[0])
  manual.push(
    '### ' + code(name),
    '该入口直接导出的名称如下。',
    checker
      .getExportsOfModule(checker.getSymbolAtLocation(entry))
      .map(s => code(s.name))
      .sort()
      .join('、') + '。',
  )
  for (const f of targets(entry)) emitFile(f, true)
}
manual.push('### 宿主、玩家、作品、编辑器与启动器数据')
for (const file of dtos) emitFile(source(file))
manual.push(
  '### 其他源码工作区入口',
  '以下按工作区包的入口列出可导入符号，并附各定义模块的声明。多个入口复用同一模块时只展开一次。',
)
for (const [name, paths] of Object.entries(options.paths).filter(
  ([key]) => !key.startsWith('@perspectra/sdk') && !key.includes('testkit'),
)) {
  const f = source(paths[0])
  const exports = checker.getExportsOfModule(checker.getSymbolAtLocation(f))
  manual.push(
    '#### ' + code(name),
    '入口 ' + code(rel(f.fileName)) + '。导出名称如下。',
    exports
      .map(s => code(s.name))
      .sort()
      .join('、') + '。',
  )
  for (const module of targets(f)) emitFile(module, true)
}
const doc = manual.join('\n\n').replaceAll(/\r\n/g, '\n') + '\n'
for (const path of read(runtimeDir + 'http-server.ts').matchAll(/'(\/(?:api|frontend-api)\/[a-z0-9/-]+)'/g))
  if (!doc.includes(path[1])) throw Error('Undocumented HTTP path ' + path[1])
writeFileSync(output, doc)
console.log(
  JSON.stringify({
    version: version.version,
    editorDispatcher: editorOps.length - 3,
    workbenchExtra: 5,
    launcherDispatcher: desktopOps.length,
    launcherNativeExtra: 7,
    capabilities: inventory.total,
    recipes: catalog.capabilities.length,
    declarationFiles: seen.size,
    bytes: Buffer.byteLength(doc),
  }),
)
