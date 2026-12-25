import { spawn } from 'node:child_process';

const services = [
  { name: 'backend', color: '\x1b[36m', args: ['--prefix', 'backend', 'run', 'dev'] },
  { name: 'frontend', color: '\x1b[32m', args: ['--prefix', 'frontend', 'run', 'dev'] },
];

const reset = '\x1b[0m';
const children = services.map((svc) => {
  const child = spawn('npm', svc.args, { stdio: ['inherit', 'pipe', 'pipe'] });
  const prefix = `${svc.color}[${svc.name}]${reset} `;

  const pipeLines = (stream, target) => {
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        target.write(`${prefix}${line}\n`);
      }
    });
    stream.on('end', () => {
      if (buffer) target.write(`${prefix}${buffer}\n`);
    });
  };

  pipeLines(child.stdout, process.stdout);
  pipeLines(child.stderr, process.stderr);

  child.on('exit', (code) => {
    if (code && code !== 0 && !shuttingDown) {
      console.error(`${prefix}exited with code ${code}`);
      shutdown(code);
    }
  });

  return child;
});

let shuttingDown = false;
function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  setTimeout(() => process.exit(exitCode), 200);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
