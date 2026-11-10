// Gera um único ponte.cjs com ws + nfc-pcsc embutidos.
// O módulo nativo (pcsclite.node) fica AO LADO do bundle: `bindings` faz busca de
// diretório em runtime, então é trocado por um stub que carrega ./pcsclite.node.
// Uso: node scripts/bundle.mjs <entrada> <saída>
import { build } from 'esbuild';

const bindingsStub = {
  name: 'bindings-stub',
  setup(b) {
    b.onResolve({ filter: /^bindings$/ }, () => ({ path: 'bindings', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: `
        const path = require('path');
        module.exports = function bindings() {
          return require(path.join(__dirname, 'pcsclite.node'));
        };
      `,
      loader: 'js',
    }));
  },
};

await build({
  entryPoints: [process.argv[2]],
  outfile: process.argv[3],
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  // dependências opcionais do ws (aceleradores nativos) — não usadas
  external: ['bufferutil', 'utf-8-validate'],
  plugins: [bindingsStub],
  logLevel: 'warning',
  legalComments: 'none',
});
