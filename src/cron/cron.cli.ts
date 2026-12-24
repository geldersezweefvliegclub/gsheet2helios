import { connect, Socket } from 'node:net';
import { CronAntwoord, cronSocket, CronVerzoek } from './cron.socket';

// Cron jobs met de hand starten, in de draaiende applicatie (cron.service.ts):
//   docker exec <container> cron list
//   docker exec <container> cron run <naam> [--datum yyyy-MM-dd]
// Lokaal: npm run cron -- list
const GEBRUIK = `Gebruik:
  cron list                                 alle cron jobs, met schema en volgende run
  cron run <naam> [--datum yyyy-MM-dd]      start een job nu en wacht erop; zonder --datum: vandaag`;

export function leesArgumenten(args: string[]): CronVerzoek | undefined {
  if (args.length === 1 && args[0] === 'list') {
    return { opdracht: 'list' };
  }
  const [opdracht, naam, ...rest] = args.flatMap((arg) => arg.startsWith('--datum=') ? ['--datum', arg.slice(8)] : [arg]);
  if (opdracht !== 'run' || !naam || naam.startsWith('-')) {
    return undefined;
  }
  if (rest.length === 0) {
    return { opdracht, naam };
  }
  return rest.length === 2 && rest[0] === '--datum' ? { opdracht, naam, datum: rest[1] } : undefined;
}

// geeft de exit code: 0 = goed, 1 = fout
export function vraag(verzoek: CronVerzoek, toon: (tekst: string) => void): Promise<number> {
  return new Promise((klaar) => {
    let buffer = '';
    let code: number | undefined;
    const socket: Socket = connect(cronSocket(), () => socket.write(`${JSON.stringify(verzoek)}\n`));
    socket.setEncoding('utf8');
    socket.on('data', (data: string) => {
      buffer += data;
      const regels = buffer.split('\n');
      buffer = regels.pop()!;
      for (const regel of regels) {
        const antwoord: CronAntwoord = JSON.parse(regel);
        if (antwoord.tekst !== undefined) {
          toon(antwoord.tekst);
        }
        if (antwoord.klaar) {
          code = antwoord.goed ? 0 : 1;
        }
      }
    });
    socket.on('error', (error: Error) => toon(`Geen verbinding met de applicatie (draait hij?): ${error.message}`));
    socket.on('close', () => {
      if (code === undefined) {
        toon('De verbinding is verbroken voordat de job klaar was, zie de log');
      }
      klaar(code ?? 1);
    });
  });
}

async function main(): Promise<void> {
  const verzoek = leesArgumenten(process.argv.slice(2));
  if (!verzoek) {
    console.error(GEBRUIK);
    process.exitCode = 2;
    return;
  }
  process.exitCode = await vraag(verzoek, (tekst) => console.log(tekst));
}

if (require.main === module) {
  void main();
}
