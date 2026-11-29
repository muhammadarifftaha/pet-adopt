/**
 * Fails when the route files in a site's src/app are not exactly what Pet Adopt's templates produce.
 * Run from the site (the working directory is the site's folder; the engine's packages are found
 * through its node_modules).
 *   pnpm check:glue            check
 *   pnpm check:glue --write    write the route files and the manifest again from the templates
 *
 * Every file under src/app is generated: it re-exports a route module of an engine package
 * (`@pet-adopt/site/routes/site/...`, `@pet-adopt/admin/routes/...`, `@pet-adopt/core/routes/handlers/...`:
 * that package's src/routes) and states Next's segment config (`instant`, `ensureStatic`) as
 * literals. The templates are data in ../glue/templates.ts, ../glue/render.ts turns one into a file's text, and
 * .pet-adopt/manifest.json records each file with its template and hash. Eight checks:
 *
 *  1. Every template's file exists and equals its rendering byte for byte.
 *  2. Nothing else is under src/app, and no other file in the site's src/ or at its root starts with the
 *     generated mark.
 *  3. .pet-adopt/manifest.json is what the templates give, byte for byte.
 *  4. Every rendering is plain glue: at most 600 bytes, and only the 'use client' directive, bare
 *     stylesheet imports, one `export { names } from '...'` and `export const <config key> =
 *     <literal>`. An error boundary's file exports `default` and nothing else.
 *  5. Every template's module exists and exports each name the file passes on, and nothing else that
 *     Next would look for in a route file (`metadata`, `generateStaticParams`, `GET`, segment config
 *     and the like): Next would never see it. An error boundary's module is a client module and no
 *     other route module is; every stylesheet resolves. A screen module (src/routes/<area>/screens)
 *     exports only `default` and `screenMetadata`, the two names the router reads.
 *  6. Every file directly in a src/routes/<area> folder is some template's module or stylesheet (or
 *     a listed helper): a route module that no route file serves fails here.
 *  7. Template ids and paths are unique, versions are positive whole numbers.
 *  8. A template's version always gives the same file: ../glue/history.json records the hash of
 *     every `<id>@<version>` ever rendered here, and a rendering whose hash differs from the recorded
 *     one fails (raise the version). `--write` adds new entries and never changes one.
 *
 * To change a route file, change its template (and raise the template's version), then run
 * `pnpm check:glue --write`. Never edit a file under src/app by hand.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import ts from 'typescript'

import { GENERATED_MARK, hashOf, manifestText, moduleOf, pathOf, render } from '../glue/render'
import { REPOSITORY_SETTINGS as SETTINGS, type Area } from '../glue/settings'
import { TEMPLATES, type Template } from '../glue/templates'

const ROOT = process.cwd()
const SRC = path.join(ROOT, 'src')
/** The source folder of an engine package, as this site has it installed. */
const packageSrc = (name: string) => realpathSync(path.join(ROOT, 'node_modules', '@pet-adopt', name, 'src'))
/** An engine module name (`@pet-adopt/<package>/<path under src>`) as a path, or null for any other name. */
const enginePath = (spec: string) => {
  const m = /^@pet-adopt\/(core|site|admin)\/(.+)$/.exec(spec)
  return m ? path.join(packageSrc(m[1]), m[2]) : null
}
const MANIFEST = '.pet-adopt/manifest.json'
const HISTORY = path.relative(ROOT, path.resolve(import.meta.dirname, '../glue/history.json')).split(path.sep).join('/')

/** Files in a src/routes/<area> folder that no route file imports directly: the routers' screen maps. */
const HELPERS = ['admin/screens.ts', 'admin/email-screens.ts', 'admin/authentication-screens.ts', 'editor/screens.ts']
/** Next's segment config: the only constants a route file may export. */
const CONFIG_KEYS = ['instant', 'ensureStatic', 'prefetch', 'revalidate', 'dynamic', 'dynamicParams', 'fetchCache', 'runtime', 'preferredRegion', 'maxDuration']
/**
 * The other names Next reads from a route file. A route module that exports one its template does
 * not pass on has written something Next never sees.
 */
const NEXT_NAMES = [
  'metadata', 'generateMetadata', 'viewport', 'generateViewport', 'generateStaticParams', 'generateSitemaps', 'generateImageMetadata',
  'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS',
]
/** What a router reads from a screen module (the admin package's src/lib/admin/screen-router.tsx). */
const SCREEN_NAMES = ['default', 'screenMetadata']
const MAX_BYTES = 600

const write = process.argv.includes('--write')
const posix = (file: string) => file.split(path.sep).join('/')
const rel = (file: string) => posix(path.relative(ROOT, file))
const read = (file: string) => (existsSync(file) && statSync(file).isFile() ? readFileSync(file, 'utf8') : null)

const problems: string[] = []
const fail = (message: string) => problems.push(message)

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.DS_Store') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

const rendered = TEMPLATES.map((template) => ({ template, file: pathOf(template, SETTINGS), text: render(template, SETTINGS) }))
const manifest = manifestText(SETTINGS)

/** The hash each `<id>@<version>` has rendered to, as recorded; `--write` only ever adds to it. */
function readHistory(): Record<string, string> {
  const text = read(path.join(ROOT, HISTORY))
  if (text === null) return {}
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.values(parsed).every((value) => typeof value === 'string')) {
      return parsed as Record<string, string>
    }
  } catch {
    // Reported below.
  }
  fail(`${HISTORY} is not a JSON object of "<id>@<version>": "<hash>" pairs.`)
  return {}
}
const history = readHistory()
const historyText = (entries: Record<string, string>) =>
  JSON.stringify(Object.fromEntries(Object.entries(entries).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))), null, 2) + '\n'

// ---- --write ---------------------------------------------------------------------------------------

if (write) {
  let written = 0
  const put = (file: string, text: string) => {
    const abs = path.join(ROOT, file)
    if (read(abs) === text) return
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, text)
    written += 1
    console.log(`  wrote ${file}`)
  }
  for (const { file, text } of rendered) put(file, text)
  put(MANIFEST, manifest)
  // History: new versions are added; a recorded one is never replaced (check 8 reports it instead).
  for (const { template, text } of rendered) history[`${template.id}@${template.version}`] ??= hashOf(text)
  put(HISTORY, historyText(history))
  console.log(written ? `Wrote ${written} file(s).` : 'Nothing to write: the route files and the manifest are up to date.')
}

// ---- 7. The templates themselves --------------------------------------------------------------------

const seenIds = new Set<string>()
const seenPaths = new Set<string>()
for (const { template, file } of rendered) {
  if (!/^[a-z]+\.[a-z][a-z-]*$/.test(template.id)) fail(`Template id "${template.id}" is not <area>.<name> in lower case.`)
  if (seenIds.has(template.id)) fail(`Two templates have the id "${template.id}".`)
  if (seenPaths.has(file)) fail(`Two templates write ${file}.`)
  seenIds.add(template.id)
  seenPaths.add(file)
  if (!Number.isInteger(template.version) || template.version < 1) fail(`Template ${template.id}: version ${template.version} is not a positive whole number.`)
  if (template.names.length === 0 || new Set(template.names).size !== template.names.length) fail(`Template ${template.id}: its names are empty or repeat.`)
  if (template.names.some((name) => !/^[A-Za-z_$][\w$]*$/.test(name))) fail(`Template ${template.id}: a name is not an identifier.`)
}

// ---- 1. Every route file is its template's rendering -------------------------------------------------

for (const { template, file, text } of rendered) {
  const found = read(path.join(ROOT, file))
  if (found === null) fail(`${file} is missing (template ${template.id}). Run pnpm check:glue --write.`)
  else if (found !== text) fail(`${file} differs from template ${template.id}@${template.version}. It is generated: change the template, or run pnpm check:glue --write.`)
}

// ---- 2. Nothing else in the app folder, no stray generated files -------------------------------------

const APP = path.join(ROOT, SETTINGS.appDir)
for (const file of walk(APP)) {
  if (!seenPaths.has(rel(file))) fail(`${rel(file)} is in the app folder but no template produces it. Route bodies live in src/routes, components in src/components.`)
}
const rootFiles = readdirSync(ROOT, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(ROOT, entry.name))
for (const file of [...walk(SRC), ...rootFiles]) {
  if (seenPaths.has(rel(file)) || !/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|css)$/.test(file)) continue
  if (readFileSync(file, 'utf8').startsWith(GENERATED_MARK)) fail(`${rel(file)} starts with "${GENERATED_MARK}" but no template produces it.`)
}

// ---- 3. The manifest --------------------------------------------------------------------------------

const foundManifest = read(path.join(ROOT, MANIFEST))
if (foundManifest === null) fail(`${MANIFEST} is missing. Run pnpm check:glue --write.`)
else if (foundManifest !== manifest) fail(`${MANIFEST} is not what the templates give. Run pnpm check:glue --write.`)

// ---- 8. A version always gives the same file ----------------------------------------------------------

for (const { template, text } of rendered) {
  const key = `${template.id}@${template.version}`
  const recorded = history[key]
  if (recorded === undefined) fail(`${HISTORY} has no entry for ${key}. Run pnpm check:glue --write.`)
  else if (recorded !== hashOf(text))
    fail(`Template ${key} no longer gives the file it gave before (${HISTORY}). Raise its version, then run pnpm check:glue --write; a recorded version never changes.`)
}
if (read(path.join(ROOT, HISTORY)) !== null && read(path.join(ROOT, HISTORY)) !== historyText(history) && !problems.some((p) => p.startsWith(HISTORY)))
  fail(`${HISTORY} is not written the way --write writes it (sorted, two spaces). Run pnpm check:glue --write.`)

// ---- 4. A rendering is plain glue ---------------------------------------------------------------------

const parse = (file: string, text: string) =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
const exported = (node: ts.Node) => ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
const isDefault = (node: ts.Node) => ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
const isLiteral = (node: ts.Expression) =>
  ts.isStringLiteral(node) || ts.isNumericLiteral(node) || node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword

/** Why a generated file's text is more than glue, or an empty list. */
function glueProblems(template: Template, file: string, text: string): string[] {
  const out: string[] = []
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes > MAX_BYTES) out.push(`is ${bytes} bytes (at most ${MAX_BYTES})`)
  if (!text.startsWith(`${GENERATED_MARK}: route ${template.id}, template ${template.version}.\n`)) out.push('does not start with its generated mark')
  const source = parse(file, text)
  let reExports = 0
  source.statements.forEach((statement, index) => {
    if (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression) && statement.expression.text === 'use client') {
      if (!template.client || index !== 0) out.push(`has 'use client' where it does not belong`)
    } else if (ts.isImportDeclaration(statement)) {
      if (statement.importClause) out.push('imports names (only bare stylesheet imports are allowed)')
    } else if (ts.isExportDeclaration(statement)) {
      reExports += 1
      if (statement.isTypeOnly || !statement.moduleSpecifier || !statement.exportClause || !ts.isNamedExports(statement.exportClause)) {
        out.push('has an export that is not `export { names } from`')
        return
      }
      for (const spec of statement.exportClause.elements) {
        if (spec.propertyName || spec.isTypeOnly) out.push(`renames or type-exports ${spec.name.text}`)
        if (CONFIG_KEYS.includes(spec.name.text)) out.push(`re-exports the segment config "${spec.name.text}", which Next only reads as a literal in the route file`)
        if (template.client && spec.name.text !== 'default') out.push(`is a client file but exports ${spec.name.text}`)
      }
    } else if (ts.isVariableStatement(statement) && exported(statement) && statement.declarationList.flags & ts.NodeFlags.Const) {
      for (const declaration of statement.declarationList.declarations) {
        const name = ts.isIdentifier(declaration.name) ? declaration.name.text : '(pattern)'
        if (!CONFIG_KEYS.includes(name)) out.push(`exports the constant ${name}, which is not segment config`)
        if (!declaration.initializer || !isLiteral(declaration.initializer)) out.push(`sets ${name} to something other than a literal`)
        if (template.client) out.push(`is a client file but sets ${name}`)
      }
    } else {
      out.push(`has a statement that is not glue: ${statement.getText(source).split('\n')[0]}`)
    }
  })
  if (reExports !== 1) out.push(`has ${reExports} re-exports (exactly one)`)
  if (template.client && !source.statements.some((s) => ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression) && s.expression.text === 'use client'))
    out.push(`is an error boundary without 'use client'`)
  return out
}

for (const { template, file, text } of rendered) for (const problem of glueProblems(template, file, text)) fail(`Template ${template.id}: its file ${problem}.`)

// ---- 5. Modules and stylesheets exist, and export what the files pass on ------------------------------

/** A module name of this site (`@/…`) as a file, or null when no file has that name. */
function localFile(spec: string): string | null {
  const base = enginePath(spec)
  if (!base) return null
  for (const ext of ['', '.ts', '.tsx']) if (read(base + ext) !== null) return base + ext
  return null
}

/** The names a module exports, whether it is a client module, and whether it has an `export *`. */
function exportsOf(file: string): { names: Set<string>; client: boolean; star: boolean } {
  const source = parse(file, readFileSync(file, 'utf8'))
  const names = new Set<string>()
  let star = false
  for (const statement of source.statements) {
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) names.add('default')
    else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly && (!statement.exportClause || ts.isNamespaceExport(statement.exportClause))) {
      if (statement.exportClause) names.add(statement.exportClause.name.text)
      else star = true
    }
    else if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause) && !statement.isTypeOnly) {
      for (const spec of statement.exportClause.elements) if (!spec.isTypeOnly) names.add(spec.name.text)
    } else if (exported(statement)) {
      if (isDefault(statement)) names.add('default')
      else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text)
      } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) names.add(statement.name.text)
    }
  }
  const first = source.statements[0]
  const client = !!first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === 'use client'
  return { names, client, star }
}

const served = new Set<string>() // files in the packages' src/routes that a template names
for (const { template } of rendered) {
  const spec = moduleOf(template, SETTINGS)
  const file = localFile(spec)
  if (!file) {
    fail(`Template ${template.id}: the module ${spec} is not a file.`)
    continue
  }
  served.add(file)
  const { names, client, star } = exportsOf(file)
  for (const name of template.names) if (!names.has(name)) fail(`Template ${template.id}: ${rel(file)} does not export ${name}.`)
  if (star) fail(`Template ${template.id}: ${rel(file)} has an \`export *\`, so its exports cannot be checked. Name them.`)
  for (const name of names) {
    if (template.names.includes(name)) continue
    if (name === 'default' || NEXT_NAMES.includes(name))
      fail(`Template ${template.id}: ${rel(file)} exports ${name}, but the route file does not pass it on, so Next never sees it. Add it to the template's names (and raise the version), or remove it.`)
    else if (CONFIG_KEYS.includes(name))
      fail(`Template ${template.id}: ${rel(file)} exports the segment config "${name}", which Next only reads as a literal in the route file. Put it in the template's config.`)
  }
  if (template.client && !client) fail(`Template ${template.id}: ${rel(file)} must start with 'use client' (it is an error boundary's component).`)
  if (!template.client && client) fail(`Template ${template.id}: ${rel(file)} says 'use client', but route modules run on the server (only error boundaries are client modules).`)
  for (const style of template.styles ?? []) {
    const styleSpec = SETTINGS.styles[style]
    if (enginePath(styleSpec)) {
      const styleFile = localFile(styleSpec)
      if (styleFile) served.add(styleFile)
      else fail(`Template ${template.id}: the stylesheet ${styleSpec} is not a file.`)
    } else {
      const packageName = styleSpec.split('/').slice(0, styleSpec.startsWith('@') ? 2 : 1).join('/')
      if (!existsSync(path.join(ROOT, 'node_modules', packageName))) fail(`Template ${template.id}: the stylesheet ${styleSpec} names a package that is not installed.`)
    }
  }
}

// Screen modules: a router reads `default` and `screenMetadata` and nothing else, so `metadata` or
// `generateMetadata` on a screen would be dropped without a word.
for (const area of Object.keys(SETTINGS.modules) as Area[]) {
  const spec = SETTINGS.modules[area]
  const dir = enginePath(spec)
  if (!dir) continue
  for (const file of walk(path.join(dir, 'screens'))) {
    if (!/\.tsx?$/.test(file)) continue
    const { names, star } = exportsOf(file)
    if (star) fail(`${rel(file)} has an \`export *\`, so its exports cannot be checked. Name them.`)
    if (!names.has('default')) fail(`${rel(file)} is a screen module without a default export (the screen).`)
    for (const name of names) {
      if (!SCREEN_NAMES.includes(name))
        fail(`${rel(file)} is a screen module that exports ${name}. The router reads only ${SCREEN_NAMES.join(' and ')}: a title goes in the route table or in screenMetadata, shared code in src/lib or src/components.`)
    }
  }
}

// ---- 6. No route module without a route file ----------------------------------------------------------

for (const area of Object.keys(SETTINGS.modules) as Area[]) {
  const spec = SETTINGS.modules[area]
  const dir = enginePath(spec)
  if (!dir) continue
  if (!existsSync(dir)) {
    fail(`${rel(dir)} is missing (the ${area} route modules).`)
    continue
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name === '.DS_Store') continue
    const file = path.join(dir, entry.name)
    if (served.has(file) || HELPERS.includes(posix(path.relative(path.dirname(dir), file)))) continue
    fail(`${rel(file)} is a route module that no route file serves. Add a template for it, or move it out of ${rel(dir)}.`)
  }
}

// ---- Result ------------------------------------------------------------------------------------------

if (problems.length) {
  console.error(`check:glue found ${problems.length} problem(s):`)
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}
console.log(`Glue OK: ${rendered.length} route files in ${SETTINGS.appDir} equal their templates, nothing else is there, and ${MANIFEST} and ${HISTORY} match.`)
process.exit(0)
