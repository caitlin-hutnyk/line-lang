'use strict';

/*
 * A stand-in for the `vscode` module, just enough for the pieces that draw squiggles and code lenses, so they run in plain node.
 * Use: require this file before requiring src/diagnostics.js or src/codelens.js.
 */

const Module = require('node:module');

class Position {
  constructor(line, character) {
    this.line = line;
    this.character = character;
  }
}

class Range {
  constructor(startLine, startCharacter, endLine, endCharacter) {
    this.start = new Position(startLine, startCharacter);
    this.end = new Position(endLine, endCharacter);
  }
}

class Location {
  constructor(uri, position) {
    this.uri = uri;
    this.range = position;
  }
}

class Diagnostic {
  constructor(range, message, severity) {
    this.range = range;
    this.message = message;
    this.severity = severity;
  }
}

class DiagnosticRelatedInformation {
  constructor(location, message) {
    this.location = location;
    this.message = message;
  }
}

class CodeLens {
  constructor(range, command) {
    this.range = range;
    this.command = command;
  }
}

class EventEmitter {
  constructor() {
    this.event = () => ({ dispose() {} });
  }

  fire() {}
}

const DiagnosticSeverity = Object.freeze({ Error: 0, Warning: 1, Information: 2, Hint: 3 });
const EndOfLine = Object.freeze({ LF: 1, CRLF: 2 });

class CodeAction {
  constructor(title, kind) {
    this.title = title;
    this.kind = kind;
  }
}

const CodeActionKind = Object.freeze({ QuickFix: 'quickfix' });

class WorkspaceEdit {
  constructor() {
    this.replaced = [];
    this.deleted = [];
  }

  delete(uri, range) {
    this.deleted.push({ uri, range });
  }

  replace(uri, range, text) {
    this.replaced.push({ uri, range, text });
  }
}

const makeVscode = (settings = {}, { documents = null, applyResult = true } = {}) => {
  const collections = [];
  const applied = [];
  const warnings = [];
  return {
    Position,
    Range,
    Location,
    Diagnostic,
    DiagnosticRelatedInformation,
    DiagnosticSeverity,
    CodeLens,
    EventEmitter,
    EndOfLine,
    WorkspaceEdit,
    CodeAction,
    CodeActionKind,
    languages: {
      createDiagnosticCollection: () => {
        const store = new Map();
        const collection = { store, set: (uri, list) => store.set(uri.toString(), list), delete: uri => store.delete(uri.toString()), dispose() {} };
        collections.push(collection);
        return collection;
      }
    },
    workspace: {
      getConfiguration: () => ({ get: (key, fallback) => (key in settings ? settings[key] : fallback) }),
      openTextDocument: async uri => (documents && documents.get(uri.toString())) || undefined,
      applyEdit: async edit => {
        applied.push(edit);
        return applyResult;
      }
    },
    window: { showWarningMessage: async message => warnings.push(message) },
    collections,
    applied,
    warnings
  };
};

/** Make `require('vscode')` give `stub` (until restore()). */
const installVscode = stub => {
  const original = Module._load;
  Module._load = function load(request, ...rest) {
    return request === 'vscode' ? stub : original.call(this, request, ...rest);
  };
  return () => {
    Module._load = original;
  };
};

/** A document and a service that serves one state, enough for LineDiagnostics.update and LineCodeLenses.provideCodeLenses. */
const documentFor = (text, version = 3, eol = 1) => {
  const lines = text.split(/\r?\n/);
  return { uri: { toString: () => 'file:///plan.line', fsPath: '/plan.line' }, version, eol, getText: () => text, lineCount: lines.length, lineAt: index => ({ text: lines[index] }) };
};
const serviceFor = state => ({ state: () => state });

module.exports = { makeVscode, installVscode, documentFor, serviceFor };
