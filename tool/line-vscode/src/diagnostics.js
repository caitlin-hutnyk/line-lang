'use strict';

const vscode = require('vscode');
const { splitLines, buildViewModel } = require('./core/viewmodel');
const { stripComment, lastMainLine } = require('./core/lines');

const SOURCE = 'Line checker';
const MAX_GOAL_DIAGNOSTICS = 8;

const severityFromSetting = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  information: vscode.DiagnosticSeverity.Information,
  hint: vscode.DiagnosticSeverity.Hint
};

/** Squiggles from the checker's PLAN ERROR / WARNING messages, kept in step with what is in the editor now. */
/**
 * What an unplanned steer says. A case that matches here but cannot act (an older checker does not name it) is told as that. A spot where the
 * next decision is a send-in (our mon fainted) is not "uncovered" in the sense of a missing move: it needs a `send` case, and the line to start from
 * is given (the HP of her own case, `Linoone-Galar vs Solrock -> Night Slash`, never matched a fainted mon, which read like a bug). Anything else has no case at all.
 */
const unplannedMessage = (item, where) => {
  if (item.blocked) return `${where}, where a case matches but can't act: ${item.blocked.why}`;
  if (item.needsSend) {
    // (after a death and the send tag are what a send-in is: not said again)
    const extras = item.tags.filter(tag => tag !== 'send').join(', ');
    return `${item.share} of fights: ${item.situation}${extras ? ` (${extras})` : ''}: pick who comes in (${item.sendLine})`;
  }
  return `${where} and no case covers it`;
};

class LineDiagnostics {
  /** @param {import('./service').LineService} service */
  constructor(service) {
    this.collection = vscode.languages.createDiagnosticCollection('line');
    this.service = service;
  }

  update(document) {
    const state = this.service.state(document.uri.toString());
    if (!state || !state.report) {
      this.collection.delete(document.uri);
      return;
    }
    const lines = splitLines(document.getText());
    const model = buildViewModel({ fileName: '', lines, documentVersion: document.version, state });
    const diagnostics = model.problems.map(problem => {
      const range = new vscode.Range(problem.line, problem.start, problem.line, Math.max(problem.start, problem.end));
      const severity = problem.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning;
      const diagnostic = new vscode.Diagnostic(range, problem.message, severity);
      diagnostic.source = SOURCE;
      if (problem.code) diagnostic.code = problem.code;
      // the line that matters for it: for a case that never runs, the case above it that matches first
      if (problem.related && problem.related.length) {
        diagnostic.relatedInformation = problem.related.map(entry => new vscode.DiagnosticRelatedInformation(new vscode.Location(document.uri, new vscode.Position(entry.line, 0)), entry.message));
      }
      return diagnostic;
    });
    // cases that match spots they cannot act in, and the open goals, are listed unless the plan has an error (a warning does not hide them)
    if (!model.problems.some(problem => problem.severity === 'error')) {
      diagnostics.push(...this.blockedDiagnostics(document, lines, model));
      diagnostics.push(...this.goalDiagnostics(document, lines, model));
    }
    this.collection.set(document.uri, diagnostics);
  }

  /**
   * A case that matches spots but cannot act in them (the checker's cases[].blocked): "can't act in 91% of fights: Paras is already in (52%),
   * Paras has fainted (39%)", on its own line, with the later cases that fit those spots as related information.
   */
  blockedDiagnostics(document, lines, model) {
    return (model.blockedCases || []).map(blocked => {
      const code = stripComment(lines[blocked.line] || '');
      const start = code.length - code.trimStart().length;
      const range = new vscode.Range(blocked.line, start, blocked.line, Math.max(start, code.trimEnd().length));
      const diagnostic = new vscode.Diagnostic(range, blocked.message, vscode.DiagnosticSeverity.Warning);
      diagnostic.source = SOURCE;
      diagnostic.code = 'blocked';
      if (blocked.fits.length) {
        diagnostic.relatedInformation = blocked.fits.map(
          fit => new vscode.DiagnosticRelatedInformation(new vscode.Location(document.uri, new vscode.Position(fit.line, 0)), `fits the spots this case cannot act in: put it above this one (${fit.text})`)
        );
      }
      return diagnostic;
    });
  }

  /**
   * Unplanned steers (situations no case covers, or where the case that matches cannot act and says nothing else about it), marked on the
   * last line of the main plan: the Problems panel then lists what is left to plan, like Lean's unsolved goals. Planned steers (`-> steer`)
   * are not problems. Goals under the coverage bar (0.1% of fights) are only a hint. The severity is a setting.
   */
  goalDiagnostics(document, lines, model) {
    const setting = vscode.workspace.getConfiguration('line').get('coverage.severity', 'warning');
    const open = model.steer.filter(item => !item.planned && !(item.blocked && item.blocked.fromChecker && item.blocked.line !== null));
    if (setting === 'off' || !open.length) return [];
    const anchor = lastMainLine(lines);
    const code = stripComment(lines[anchor] || '');
    const start = code.length - code.trimStart().length;
    const range = new vscode.Range(anchor, start, anchor, Math.max(start, code.trimEnd().length));
    const wanted = severityFromSetting[setting] === undefined ? vscode.DiagnosticSeverity.Warning : severityFromSetting[setting];
    return open.slice(0, MAX_GOAL_DIAGNOSTICS).map(item => {
      const extras = [item.afterDeath ? 'after a death' : '', ...item.tags].filter(Boolean).join(', ');
      const where = `${item.share} of fights reach ${item.situation}${extras ? ` (${extras})` : ''}`;
      const message = unplannedMessage(item, where);
      const diagnostic = new vscode.Diagnostic(range, message, item.overBar ? wanted : vscode.DiagnosticSeverity.Hint);
      diagnostic.source = SOURCE;
      diagnostic.code = 'unplanned-steer';
      if (item.parentLine !== null) {
        diagnostic.relatedInformation = [new vscode.DiagnosticRelatedInformation(new vscode.Location(document.uri, new vscode.Position(item.parentLine, 0)), 'the case just before it')];
      }
      return diagnostic;
    });
  }

  clear(uri) {
    this.collection.delete(uri);
  }

  dispose() {
    this.collection.dispose();
  }
}

module.exports = { LineDiagnostics, SOURCE };
