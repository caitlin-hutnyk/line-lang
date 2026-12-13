// Spike: VS Code's workbench in the page (monaco-vscode-api), a test extension in the web-worker extension host, the Line grammar.
import { initialize, LogLevel } from '@codingame/monaco-vscode-api'
import { registerExtension, ExtensionHostKind } from '@codingame/monaco-vscode-api/extensions'
import getWorkbenchServiceOverride from '@codingame/monaco-vscode-workbench-service-override'
import getQuickAccessServiceOverride from '@codingame/monaco-vscode-quickaccess-service-override'
import getExtensionServiceOverride from '@codingame/monaco-vscode-extensions-service-override'
import getFilesServiceOverride, { RegisteredFileSystemProvider, RegisteredMemoryFile, registerFileSystemOverlay, createIndexedDBProviders } from '@codingame/monaco-vscode-files-service-override'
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
import sampleLine from '../../examples/youtube/smallant-brawly/brawly.line?raw'
import sampleBox from '../../examples/youtube/smallant-brawly/box.txt?raw'

const workers = {
  editorWorkerService: new URL('monaco-editor/esm/vs/editor/editor.worker.js', import.meta.url),
  extensionHostWorkerMain: new URL('@codingame/monaco-vscode-api/workers/extensionHost.worker', import.meta.url),
  TextMateWorker: new URL('@codingame/monaco-vscode-textmate-service-override/worker', import.meta.url),
  OutputLinkDetectionWorker: new URL('@codingame/monaco-vscode-output-service-override/worker', import.meta.url),
  LocalFileSearchWorker: new URL('@codingame/monaco-vscode-search-service-override/worker', import.meta.url)
}
window.MonacoEnvironment = { getWorkerUrl: (_, label) => workers[label]?.toString(), getWorkerOptions: () => ({ type: 'module' }) }

// the workspace: an in-memory folder with one line file
const files = new RegisteredFileSystemProvider(false)
files.registerFile(new RegisteredMemoryFile(vscode.Uri.file('/workspace/brawly.line'), sampleLine))
files.registerFile(new RegisteredMemoryFile(vscode.Uri.file('/workspace/box.txt'), sampleBox))
registerFileSystemOverlay(1, files)

await createIndexedDBProviders()
await initUserConfiguration(JSON.stringify({ 'workbench.colorTheme': 'Default Dark Modern', 'editor.minimap.enabled': true, 'workbench.startupEditor': 'none' }))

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
  defaultLayout: { editors: [{ uri: vscode.Uri.file('/workspace/brawly.line'), viewColumn: 1 }], force: true },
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
window.__ready = true
