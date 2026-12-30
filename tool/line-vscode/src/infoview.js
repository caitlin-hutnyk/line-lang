'use strict';

const crypto = require('node:crypto');
const vscode = require('vscode');
const { splitLines, buildViewModel } = require('./core/viewmodel');

/*
 * The infoview: a webview beside the editor that follows the .line file you are working in, like Lean's.
 * It renders a plain JSON view model (core/viewmodel.js); all the layout lives in media/infoview.js.
 */

class Infoview {
  /**
   * @param {{extensionUri: vscode.Uri, service: import('./service').LineService}} options
   */
  constructor({ extensionUri, service }) {
    this.extensionUri = extensionUri;
    this.service = service;
    this.panel = undefined;
    this.documentUri = undefined;
    this.cursorLine = -1;
    this.dismissed = false;
    this.timer = undefined;
    this.lastModel = undefined;
    this.messagesSent = 0;
    this.expanded = new Map();
    this.flows = new Map();
  }

  /** Keys of the branch-tree nodes the user opened, per document (a node keeps its key across reruns). */
  expandedFor(documentKey) {
    if (!this.expanded.has(documentKey)) this.expanded.set(documentKey, new Set());
    return this.expanded.get(documentKey);
  }

  toggleNode(key) {
    if (!this.documentUri || typeof key !== 'string') return;
    const open = this.expandedFor(this.documentUri);
    if (open.has(key)) open.delete(key);
    else open.add(key);
    this.refresh();
  }

  /** The branches the user took in the flowchart (keys from the first turn on); `likeliest`: go on from there to the end. */
  followFlow(path, likeliest = false) {
    if (!this.documentUri || !Array.isArray(path) || !path.every(key => typeof key === 'string')) return;
    this.flows.set(this.documentUri, { path, likeliest: Boolean(likeliest) });
    this.refresh();
    // the way it found is a path like any other from here on
    if (likeliest) this.flows.set(this.documentUri, { path: this.lastModel && this.lastModel.flow ? this.lastModel.flow.path : path });
  }

  get isOpen() {
    return Boolean(this.panel);
  }

  show({ preserveFocus = true } = {}) {
    this.dismissed = false;
    if (this.panel) {
      this.panel.reveal(undefined, preserveFocus);
      return;
    }
    const mediaRoot = vscode.Uri.joinPath(this.extensionUri, 'media');
    this.panel = vscode.window.createWebviewPanel(
      'line.infoview',
      'Line infoview',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [mediaRoot] }
    );
    this.panel.webview.html = this.html(this.panel.webview, mediaRoot);
    this.panel.webview.onDidReceiveMessage(message => this.onMessage(message));
    this.panel.onDidDispose(() => {
      this.panel = undefined;
      this.dismissed = true;
    });
    this.refresh();
  }

  /** Point the infoview at a document (and the line the cursor is on). */
  setDocument(document, cursorLine) {
    this.documentUri = document.uri.toString();
    this.cursorLine = cursorLine;
    this.scheduleRefresh();
  }

  scheduleRefresh(delayMs = 120) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(), delayMs);
  }

  currentDocument() {
    if (!this.documentUri) return undefined;
    return vscode.workspace.textDocuments.find(document => document.uri.toString() === this.documentUri);
  }

  /** The model for the current document; also what the panel last showed. Used by tests and by refresh(). */
  buildModel() {
    const document = this.currentDocument();
    if (!document) return null;
    const state = this.service.state(document.uri.toString());
    return buildViewModel({
      fileName: document.uri.path.split('/').pop(),
      lines: splitLines(document.getText()),
      documentVersion: document.version,
      state,
      cursorLine: this.cursorLine,
      expanded: this.expandedFor(this.documentUri),
      flow: this.flows.get(this.documentUri)
    });
  }

  refresh() {
    clearTimeout(this.timer);
    this.lastModel = this.buildModel();
    if (!this.panel) return;
    this.messagesSent++;
    this.panel.webview.postMessage({ type: 'model', model: this.lastModel });
  }

  uri() {
    return this.documentUri ? vscode.Uri.parse(this.documentUri) : undefined;
  }

  async onMessage(message) {
    switch (message && message.type) {
      case 'ready':
        this.refresh();
        break;
      case 'reveal':
        await this.revealLine(message.line);
        break;
      case 'toggle':
        this.toggleNode(message.key);
        break;
      case 'flow':
        this.followFlow(message.path, message.likeliest);
        break;
      case 'moveCase':
        if (this.documentUri && Number.isInteger(message.from) && Number.isInteger(message.to)) {
          await vscode.commands.executeCommand('line.moveCase', this.uri(), message.from, message.to);
        }
        break;
      case 'check':
        await vscode.commands.executeCommand(message.final ? 'line.checkFinal' : 'line.check', this.uri());
        break;
      case 'buildTree':
        // the panel's button: the branch tree of a plan that was not followed by one by itself
        if (this.documentUri) this.service.buildTree(this.documentUri);
        break;
      case 'copy':
        // the paste line of a planned steer
        if (typeof message.text === 'string' && message.text.length > 0 && message.text.length < 2000) await vscode.env.clipboard.writeText(message.text);
        break;
      default:
        break;
    }
  }

  async revealLine(line) {
    const uri = this.uri();
    if (!uri || typeof line !== 'number') return;
    const document = await vscode.workspace.openTextDocument(uri);
    const visible = vscode.window.visibleTextEditors.find(editor => editor.document.uri.toString() === uri.toString());
    const position = new vscode.Position(line, 0);
    await vscode.window.showTextDocument(document, {
      viewColumn: visible ? visible.viewColumn : vscode.ViewColumn.One,
      selection: new vscode.Range(position, position),
      preserveFocus: false
    });
  }

  html(webview, mediaRoot) {
    const nonce = crypto.randomBytes(16).toString('base64');
    const style = webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, 'infoview.css'));
    const script = webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, 'infoview.js'));
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${style}">
<title>Line infoview</title>
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }

  dispose() {
    clearTimeout(this.timer);
    if (this.panel) this.panel.dispose();
  }
}

module.exports = { Infoview };
