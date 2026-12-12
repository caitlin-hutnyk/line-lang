'use strict';

const vscode = require('vscode');
const { splitLines, buildViewModel } = require('./core/viewmodel');

/** One item in the status bar: the verdict of the file in the active editor, or what the checker is doing. */
class LineStatus {
  /** @param {import('./service').LineService} service */
  constructor(service) {
    this.service = service;
    this.item = vscode.window.createStatusBarItem('line.status', vscode.StatusBarAlignment.Left, 40);
    this.item.name = 'Line checker';
    this.item.command = 'line.openInfoview';
  }

  update(editor) {
    if (!editor || editor.document.languageId !== 'line') {
      this.item.hide();
      return;
    }
    const document = editor.document;
    const state = this.service.state(document.uri.toString());
    const model = buildViewModel({ fileName: '', lines: splitLines(document.getText()), documentVersion: document.version, state });
    const errors = model.problems.filter(problem => problem.severity === 'error').length;

    if (state && state.status === 'running') {
      this.item.text = state.waiting ? '$(sync~spin) Line: waiting for the checker slot' : '$(sync~spin) Line: checking...';
      this.item.tooltip = 'The checker is running on this file';
      this.item.backgroundColor = undefined;
    } else if (errors) {
      this.item.text = `$(error) Line: ${errors} plan error${errors === 1 ? '' : 's'}`;
      this.item.tooltip = model.problems[0].message;
      this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
    } else if (model.error) {
      this.item.text = '$(warning) Line: checker failed';
      this.item.tooltip = model.error;
      this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    } else if (model.summary) {
      this.item.text = `$(beaker) Line: ${model.summary.unplannedDeath} death · ${model.summary.steer} steer`;
      this.item.tooltip = `unplanned death ${model.summary.unplannedDeath}, win ${model.summary.win}, steer ${model.summary.steer}. Click for the infoview.`;
      this.item.backgroundColor = undefined;
    } else {
      this.item.text = '$(beaker) Line';
      this.item.tooltip = 'Open the Line infoview';
      this.item.backgroundColor = undefined;
    }
    this.item.show();
  }

  dispose() {
    this.item.dispose();
  }
}

module.exports = { LineStatus };
