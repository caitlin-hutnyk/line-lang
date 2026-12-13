// throwaway web extension for the workbench spike: activates on .line files, shows a webview view and a status bar item
const vscode = require('vscode');
exports.activate = context => {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left); item.text = '$(check) Line test extension active'; item.show();
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('lineTest.view', { resolveWebviewView(view) {
    view.webview.options = { enableScripts: true };
    view.webview.html = '<!DOCTYPE html><html><body style="font-family:sans-serif;color:var(--vscode-foreground)"><h3>Webview works</h3><p id=p>script: waiting</p><script>document.getElementById("p").textContent = "script ran at " + new Date().toLocaleTimeString(); const api = acquireVsCodeApi(); api.postMessage({hello: 1});</script></body></html>';
    view.webview.onDidReceiveMessage(m => vscode.window.showInformationMessage('webview said ' + JSON.stringify(m)));
  } }));
  context.subscriptions.push(vscode.languages.registerCompletionItemProvider('line', { provideCompletionItems: () => [new vscode.CompletionItem('Fake Out'), new vscode.CompletionItem('Low Kick')] }));
};
