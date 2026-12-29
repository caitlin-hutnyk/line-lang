'use strict';

const vscode = require('vscode');
const { splitLines, buildViewModel } = require('./core/viewmodel');
const { firstContentLine } = require('./core/lines');
const { flag } = require('./settings');

/** A case that matches spots but acts in none of them (a sampled report counts those spots as its usage, the other one says unused). */
const neverActs = entry => Boolean(entry.blocked && entry.blocked.why.length && !entry.deathValue && (entry.unused || (entry.usageKind === 'share' && entry.blocked.p >= entry.usageValue * 0.999)));

const caseTitle = entry => {
  if (entry.shadowedBy) {
    const first = entry.shadowedBy.line === null ? 'an earlier case' : `line ${entry.shadowedBy.line + 1}`;
    return `$(circle-slash) never runs: ${first} matches first`;
  }
  if (entry.caughtBy) {
    const first = entry.caughtBy.line === null ? 'an earlier case' : `line ${entry.caughtBy.line + 1}`;
    return `$(circle-slash) unused: ${first} catches these spots first (${entry.caughtBy.pText})`;
  }
  // a `-> steer` case: the plan stops here on purpose, and that is how often
  if (entry.planned) return entry.planned.pText ? `$(milestone) planned steer: ${entry.planned.pText} of fights` : '$(milestone) planned steer';
  // it cannot act anywhere it matches ("Conkeldurr is still in (write "switch Roserade")"): say why, not "unused" or how often it is reached
  if (neverActs(entry)) return `$(circle-slash) can't act: ${entry.blocked.why[0].why}`;
  if (entry.unused) return '$(circle-slash) unused: nothing reaches this case';
  const icon = entry.deathValue > 0 ? '$(warning)' : '$(check)';
  const death = entry.death ? ` · death ${entry.death}` : ' · no death';
  return `${icon} ${entry.usage}${death}`;
};

const nextLabel = part => {
  if (part.kind === 'case') return part.label;
  if (part.kind === 'blocked') return part.label;
  if (part.kind === 'goal') return 'unplanned steer';
  if (part.kind === 'planned') return 'planned steer';
  if (part.kind === 'cut') return part.notFollowed ? 'not followed' : 'too rare';
  if (part.kind === 'open') return 'still going';
  return part.kind;
};

/** "next: 45% → steer · 36% → Gust · 6% → too rare" from the branch tree. */
const nextTitle = entry => {
  const shown = entry.next.slice(0, 3).map(part => `${part.shareText} → ${nextLabel(part)}`);
  const more = entry.next.length > 3 ? ' · ...' : '';
  return `next: ${shown.join(' · ')}${more}`;
};

const aiTitle = entry => `AI: ${entry.ai.map(move => (move.percent === null ? move.move : `${move.move} ${move.percent}%`)).join(', ')}`;

/** Above each case: how often the fights reach it and how often it kills; on the first line: the totals and what is still open. */
class LineCodeLenses {
  /** @param {import('./service').LineService} service */
  constructor(service) {
    this.service = service;
    this.emitter = new vscode.EventEmitter();
    this.onDidChangeCodeLenses = this.emitter.event;
  }

  refresh() {
    this.emitter.fire();
  }

  provideCodeLenses(document) {
    if (!flag('codeLens.enabled', true)) return [];
    const state = this.service.state(document.uri.toString());
    if (!state || !state.good) return [];
    const lines = splitLines(document.getText());
    const model = buildViewModel({ fileName: '', lines, documentVersion: document.version, state });
    const lenses = [];
    const at = line => new vscode.Range(line, 0, line, 0);

    if (model.summary) {
      const first = firstContentLine(lines);
      const stale = model.stale ? ' (checking...)' : '';
      const open = model.steer.filter(item => !item.planned).length;
      const planned = model.summary.plannedValue > 0 ? ` · planned steer ${model.summary.planned}` : '';
      const situations = open ? ` (${open} open situation${open === 1 ? '' : 's'})` : '';
      const title = `$(beaker) unplanned death ${model.summary.unplannedDeath} · win ${model.summary.win}${planned} · unplanned steer ${model.summary.unplanned}${situations}${stale}`;
      lenses.push(new vscode.CodeLens(at(first), { title, command: 'line.openInfoview', arguments: [document.uri], tooltip: 'Open the Line infoview' }));
    }

    for (const entry of model.cases) {
      if (entry.line === null) continue;
      lenses.push(
        new vscode.CodeLens(at(entry.line), {
          title: caseTitle(entry),
          command: 'line.revealCase',
          arguments: [document.uri, entry.index],
          tooltip: 'Show this case in the Line infoview'
        })
      );
      if (entry.ai.length) {
        lenses.push(new vscode.CodeLens(at(entry.line), { title: aiTitle(entry), command: 'line.revealCase', arguments: [document.uri, entry.index] }));
      }
      if (entry.next && entry.next.length) {
        lenses.push(
          new vscode.CodeLens(at(entry.line), {
            title: nextTitle(entry),
            command: 'line.revealCase',
            arguments: [document.uri, entry.index],
            tooltip: 'Where the branches after this case lead. Open the infoview for the full tree.'
          })
        );
      }
    }

    return lenses;
  }
}

module.exports = { LineCodeLenses, caseTitle, aiTitle, nextTitle };
