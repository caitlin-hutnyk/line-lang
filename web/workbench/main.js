// The playground page: VS Code's workbench (monaco-vscode-api) with the Line extension in the web-worker extension host.
import { initialize, LogLevel } from '@codingame/monaco-vscode-api'
import { registerExtension, ExtensionHostKind } from '@codingame/monaco-vscode-api/extensions'
import getWorkbenchServiceOverride from '@codingame/monaco-vscode-workbench-service-override'
import getQuickAccessServiceOverride from '@codingame/monaco-vscode-quickaccess-service-override'
import getExtensionServiceOverride from '@codingame/monaco-vscode-extensions-service-override'
import getFilesServiceOverride, { RegisteredFileSystemProvider, RegisteredMemoryFile, registerFileSystemOverlay, createIndexedDBProviders, IndexedDB, IndexedDBFileSystemProvider } from '@codingame/monaco-vscode-files-service-override'
import getModelServiceOverride from '@codingame/monaco-vscode-model-service-override'
import getNotificationServiceOverride from '@codingame/monaco-vscode-notifications-service-override'
import getDialogsServiceOverride from '@codingame/monaco-vscode-dialogs-service-override'
import getKeybindingsServiceOverride from '@codingame/monaco-vscode-keybindings-service-override'
import getConfigurationServiceOverride from '@codingame/monaco-vscode-configuration-service-override'
import { initUserConfiguration } from '@codingame/monaco-vscode-configuration-service-override/common'
import getTextmateServiceOverride from '@codingame/monaco-vscode-textmate-service-override'
import getThemeServiceOverride from '@codingame/monaco-vscode-theme-service-override'
import getLanguagesServiceOverride from '@codingame/monaco-vscode-languages-service-override'
import getStorageServiceOverride from '@codingame/monaco-vscode-storage-service-override'
import getLifecycleServiceOverride from '@codingame/monaco-vscode-lifecycle-service-override'
import getEnvironmentServiceOverride from '@codingame/monaco-vscode-environment-service-override'
import getLogServiceOverride from '@codingame/monaco-vscode-log-service-override'
import getStatusBarServiceOverride from '@codingame/monaco-vscode-view-status-bar-service-override'
import getExplorerServiceOverride from '@codingame/monaco-vscode-explorer-service-override'
import getPreferencesServiceOverride from '@codingame/monaco-vscode-preferences-service-override'
import getOutputServiceOverride from '@codingame/monaco-vscode-output-service-override'
import getMarkersServiceOverride from '@codingame/monaco-vscode-markers-service-override'
import getSearchServiceOverride from '@codingame/monaco-vscode-search-service-override'
import getWorkingCopyServiceOverride from '@codingame/monaco-vscode-working-copy-service-override'
import '@codingame/monaco-vscode-theme-defaults-default-extension'
import '@codingame/monaco-vscode-theme-seti-default-extension'
import * as vscode from 'vscode'
import { encode, decode, payloadFor, importShared } from './share.js'
// line-lang/examples, as /workspace/examples (editing one saves your own copy in front of it, see below)
const EXAMPLES = import.meta.glob('../../examples/**/*.{line,txt,md}', { query: '?raw', import: 'default', eager: true })

// VS Code's workers, bundled by Vite (?worker&url: the worker's own bundle, by URL)
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker.js?worker&url'
import extensionHostWorker from '@codingame/monaco-vscode-api/workers/extensionHost.worker?worker&url'
import textMateWorker from '@codingame/monaco-vscode-textmate-service-override/worker?worker&url'
import outputLinkWorker from '@codingame/monaco-vscode-output-service-override/worker?worker&url'
import fileSearchWorker from '@codingame/monaco-vscode-search-service-override/worker?worker&url'
const workers = { editorWorkerService: editorWorker, extensionHostWorkerMain: extensionHostWorker, TextMateWorker: textMateWorker, OutputLinkDetectionWorker: outputLinkWorker, LocalFileSearchWorker: fileSearchWorker }
window.MonacoEnvironment = { getWorkerUrl: (_, label) => workers[label] && new URL(workers[label], location.href).toString(), getWorkerOptions: () => ({ type: 'module' }) }

// the workspace, in layers (writes go to the first writable one): your files in IndexedDB in front, so they stay across visits; the
// examples behind them, so an edited example is your own copy (writable layer, or VS Code would open the examples read-only).
// /workspace/my-lines is the place for your own lines and box files.
const examples = new RegisteredFileSystemProvider(false)
for (const [p, text] of Object.entries(EXAMPLES)) examples.registerFile(new RegisteredMemoryFile(vscode.Uri.file('/workspace/examples/' + p.replace(/^(\.\.\/)+examples\//, '')), text))
registerFileSystemOverlay(5, examples)
const saved = new IndexedDBFileSystemProvider('file', await IndexedDB.create('line-playground', undefined, ['workspace']), 'workspace', true)
registerFileSystemOverlay(10, saved)
for (const d of ['/workspace', '/workspace/my-lines']) await saved.mkdir(vscode.Uri.file(d)).catch(() => {})

await createIndexedDBProviders()
await initUserConfiguration(JSON.stringify({ 'workbench.colorTheme': 'Default Dark Modern', 'workbench.startupEditor': 'none', 'files.autoSave': 'afterDelay' }))

const alt = new URLSearchParams(location.search).get('alt')   // ?alt=1: webviews / worker host on {{uuid}}.localhost (like the demo)
const altDomain = alt ? `${location.protocol}//{{uuid}}.${location.host}/` : undefined

await initialize({
  ...getLogServiceOverride(), ...getExtensionServiceOverride({ enableWorkerExtensionHost: true, iframeAlternateDomain: altDomain }),
  ...getModelServiceOverride(), ...getNotificationServiceOverride(), ...getDialogsServiceOverride(), ...getConfigurationServiceOverride(),
  ...getKeybindingsServiceOverride(), ...getTextmateServiceOverride(), ...getThemeServiceOverride(), ...getLanguagesServiceOverride(),
  ...getStorageServiceOverride(), ...getLifecycleServiceOverride(), ...getEnvironmentServiceOverride(), ...getStatusBarServiceOverride(),
  ...getExplorerServiceOverride(), ...getPreferencesServiceOverride(), ...getOutputServiceOverride(), ...getMarkersServiceOverride(),
  ...getSearchServiceOverride(), ...getWorkingCopyServiceOverride(), ...getFilesServiceOverride(),
  ...getWorkbenchServiceOverride(undefined, { webviewIframeAlternateDomains: altDomain }),
  ...getQuickAccessServiceOverride({ isKeybindingConfigurationVisible: () => true, shouldUseGlobalPicker: () => true })
}, document.getElementById('workbench'), {
  enableWorkspaceTrust: false,
  workspaceProvider: { trusted: true, async open() { return false }, workspace: { folderUri: vscode.Uri.file('/workspace') } },
  defaultLayout: { views: [{ id: 'workbench.explorer.fileView' }], editors: [{ uri: vscode.Uri.file('/workspace/examples/tutorial/1-header.line'), viewColumn: 1 }] },   // the first visit; later ones restore what was open
  developmentOptions: { logLevel: LogLevel.Info },
  productConfiguration: { nameShort: 'Line', nameLong: 'Line playground' }
}, { userHome: vscode.Uri.file('/') })

// the Line extension (tool/line-vscode, unchanged, bundled by web/build.js with the runtime's shims), in the web-worker extension host.
// The runtime bundle and its data are static files (Vite's public folder is web/dist); web.json tells the extension where they are.
const abs = u => new URL(u, location.href).toString()
const lineManifest = await (await fetch(abs('ext/package.json'))).json()
delete lineManifest.main; lineManifest.browser = './dist/extension.js'
lineManifest.contributes.configuration.properties['line.checkerRoot'].default = '/line'   // the browser's checkout (runtime/ file table)
const ext = registerExtension(lineManifest, ExtensionHostKind.LocalWebWorker)
ext.registerFileUrl('dist/extension.js', abs('ext/extension.js'))
for (const f of ['syntaxes/line.tmLanguage.json', 'language-configuration.json', 'media/infoview.js', 'media/infoview.css']) ext.registerFileUrl(f, abs('ext/' + f))
ext.registerFileUrl('web.json', 'data:application/json,' + encodeURIComponent(JSON.stringify({ bundle: abs('checker.js'), data: abs('data.json') })))
await ext.whenReady()

// the page's own commands (in the page's extension host): share links
const page = registerExtension({
  name: 'line-playground', publisher: 'line', version: '1.0.0', engines: { vscode: '*' },
  contributes: {
    commands: [{ command: 'linePlayground.share', title: 'Copy Share Link', category: 'Line', icon: '$(link)' }],
    menus: { 'editor/title': [{ command: 'linePlayground.share', when: 'resourceLangId == line', group: 'navigation' }], commandPalette: [{ command: 'linePlayground.share', when: 'editorLangId == line' }] }
  }
}, ExtensionHostKind.LocalProcess)
const papi = await page.getApi()
papi.commands.registerCommand('linePlayground.share', async () => {
  const ed = papi.window.activeTextEditor; if (!ed || ed.document.languageId !== 'line') return
  const p = await payloadFor(papi, ed.document), url = location.origin + location.pathname + '#share=' + await encode(p)
  await papi.env.clipboard.writeText(url)
  papi.window.showInformationMessage(`Share link copied: ${p.name}${p.box ? ' with ' + p.box.name : ' (its box file could not be read, so the link has only the line)'}.`)
})
// a share link: on load, and when a link is pasted into a tab that already has the playground open (only the fragment changes)
const openShared = async () => {
  const m = /^#share=([\w-]+)/.exec(location.hash); if (!m) return
  history.replaceState(null, '', location.pathname + location.search)
  try { await papi.window.showTextDocument(await importShared(papi, await decode(m[1]))) }
  catch (e) { papi.window.showErrorMessage('This share link could not be opened: ' + e.message) }
}
window.addEventListener('hashchange', openShared)
await openShared()
window.__ready = true
