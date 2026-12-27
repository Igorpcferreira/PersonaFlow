import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const pilotAccountId = '11111111-1111-4111-8111-111111111111';
const units = [
  { template: 'personaflow-retention.service.template', args: ['--account-id', pilotAccountId], confirm: undefined },
  { template: 'personaflow-retention-execute.service.template', args: ['--account-id', pilotAccountId, '--execute'], confirm: 'confirm' },
];

let home: string, oldRelease: string, liveRelease: string;

/** Release mínimo: o tsx falso só devolve onde e com que argumentos foi chamado. Nenhum banco é acessado. */
function installRelease(path: string) {
  mkdirSync(join(path, 'node_modules/tsx/dist'), { recursive: true });
  mkdirSync(join(path, 'src/jobs'), { recursive: true });
  writeFileSync(join(path, 'src/jobs/retention.ts'), '');
  writeFileSync(join(path, 'node_modules/tsx/dist/cli.mjs'),
    'console.log(JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2), confirm: process.env.PERSONAFLOW_RETENTION_EXECUTE }));');
}

/** Executa o ExecStart do template como o systemd faria, com o worker apontando para `workerDirectory`. */
function runUnit(template: string, workerDirectory: string, accountId = pilotAccountId) {
  const unit = readFileSync(resolve('deploy', template), 'utf8')
    .replaceAll('__PERSONAFLOW_RELEASE_DIR__', oldRelease).replaceAll('%h', home).replaceAll('/home/pedro', home);
  const values = (key: string) => unit.split('\n').filter((line) => line.startsWith(`${key}=`)).map((line) => line.slice(key.length + 1));
  const systemctl = join(home, 'bin/systemctl');
  writeFileSync(systemctl, `#!/bin/sh\n[ "$*" = "--user show --property=WorkingDirectory --value personaflow-worker.service" ] || exit 9\nprintf '%s\\n' '${workerDirectory}'\n`);
  chmodSync(systemctl, 0o755);
  const [command, ...args] = values('ExecStart')[0].replaceAll('${META_INSTAGRAM_PILOT_ACCOUNT_ID}', accountId).split(' ');
  return spawnSync(command, args, { cwd: values('WorkingDirectory')[0], encoding: 'utf8', env: {
    NODE_ENV: 'test', HOME: home, PATH: `${join(home, 'bin')}:/usr/bin:/bin`, META_INSTAGRAM_PILOT_ACCOUNT_ID: accountId,
    ...Object.fromEntries(values('Environment').map((line) => line.split('=', 2))),
  } });
}

// As units e o script são de Linux (systemd e flock).
describe.skipIf(process.platform !== 'linux')('units de retenção', () => {
  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'pf-retencao-')));
    oldRelease = join(home, 'apps/personaflow');
    liveRelease = join(home, 'apps/personaflow-releases/atual');
    for (const path of [oldRelease, join(home, 'bin'), join(home, '.local/bin'), join(home, '.local/state/personaflow')]) mkdirSync(path, { recursive: true });
    symlinkSync(process.execPath, join(home, '.local/bin/node'));
    const script = resolve('deploy/personaflow-retention.sh');
    if (existsSync(script)) {
      copyFileSync(script, join(home, '.local/bin/personaflow-retention'));
      chmodSync(join(home, '.local/bin/personaflow-retention'), 0o700);
    }
    installRelease(liveRelease);
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it.each(units)('$template roda no release do worker mesmo sem as dependências do checkout antigo', ({ template, args, confirm }) => {
    const result = runUnit(template, liveRelease);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ cwd: liveRelease, argv: ['src/jobs/retention.ts', ...args], confirm });
  });

  it.each([
    ['o worker não informa diretório', () => '', 'Release do worker não encontrado.'],
    ['o release do worker está sem dependências', () => oldRelease, 'Release do worker incompleto.'],
  ])('falha com motivo sanitizado quando %s', (_label, workerDirectory, reason) => {
    const result = runUnit(units[1].template, workerDirectory());
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toEqual({ event: 'retention.failed', reason });
  });

  it('falha sem a conta piloto configurada', () => {
    const result = runUnit(units[1].template, liveRelease, '');
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stderr).reason).toContain('META_INSTAGRAM_PILOT_ACCOUNT_ID');
  });
});
