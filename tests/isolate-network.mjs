// Preloaded by the unit and coverage runners before imports with side effects.
// A swallowed network error must still fail the test process.
import { Socket } from 'node:net';

process.env.NODE_ENV = 'test';
function unexpected() {
  const error = new Error('Unexpected network call in isolated tests. Install a provider fixture.');
  process.stderr.write(error.stack + '\n');
  process.exitCode = 1;
  throw error;
}
globalThis.fetch = async () => unexpected();
Socket.prototype.connect = unexpected;
