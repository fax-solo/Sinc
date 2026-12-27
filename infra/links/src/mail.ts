/**
 * Sends mail through a Gmail account over SMTP with TLS: free, about 500 a day,
 * and no domain needed. Cloudflare's own sending is paid.
 */
import { ApiError, type Env } from './util';

const HOST = 'smtp.gmail.com';
const TIMEOUT_MS = 15_000;

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface MailSocket {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  close(): Promise<void>;
}

export function mailReady(env: Env): boolean {
  return Boolean(env.MAIL_USER && env.MAIL_PASSWORD);
}

async function openSocket(): Promise<MailSocket> {
  // Only exists inside Cloudflare, so it is loaded when needed; tests pass their own.
  // @ts-expect-error Cloudflare's module has no types here.
  const { connect } = (await import(/* @vite-ignore */ 'cloudflare:sockets')) as {
    connect(address: object, options: object): MailSocket;
  };
  return connect({ hostname: HOST, port: 465 }, { secureTransport: 'on' });
}

const base64 = (value: string) =>
  btoa(Array.from(new TextEncoder().encode(value), (byte) => String.fromCharCode(byte)).join(''));

/** One SMTP conversation: send a line, expect an answer that starts with a code. */
export async function deliver(
  socket: MailSocket,
  user: string,
  password: string,
  mail: Mail
): Promise<void> {
  if (/[\r\n<>]/.test(mail.to + mail.subject + user)) throw new Error('Unsafe mail header');
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  const decoder = new TextDecoder();
  let buffer = '';

  const expect = async (code: string) => {
    // The last line of an answer has a space after its code: "250 OK".
    let last: RegExpExecArray | null;
    while (!(last = /(?:^|\r\n)(\d{3}) [^\r\n]*\r\n$/.exec(buffer))) {
      const { value, done } = await reader.read();
      if (done) throw new Error('Mail server closed the connection');
      buffer += decoder.decode(value, { stream: true });
    }
    buffer = '';
    if (last[1] !== code) throw new Error(`Mail server answered ${last[1]}, expected ${code}`);
  };
  const say = async (line: string, code: string) => {
    await writer.write(new TextEncoder().encode(`${line}\r\n`));
    await expect(code);
  };

  await expect('220');
  await say('EHLO sinc', '250');
  await say(`AUTH PLAIN ${base64(`\0${user}\0${password}`)}`, '235');
  await say(`MAIL FROM:<${user}>`, '250');
  await say(`RCPT TO:<${mail.to}>`, '250');
  await say('DATA', '354');
  const body = base64(mail.text).replace(/.{76}/g, '$&\r\n');
  await say(
    [
      `From: Sinc <${user}>`,
      `To: <${mail.to}>`,
      `Subject: ${mail.subject}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@${user.split('@')[1]}>`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      body,
      '.',
    ].join('\r\n'),
    '250'
  );
  await writer.write(new TextEncoder().encode('QUIT\r\n'));
}

export async function sendMail(
  env: Env,
  mail: Mail,
  open: () => Promise<MailSocket> = openSocket
): Promise<void> {
  let socket: MailSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    socket = await open();
    await Promise.race([
      // Google shows app passwords in groups of four.
      deliver(socket, env.MAIL_USER ?? '', (env.MAIL_PASSWORD ?? '').replace(/\s/g, ''), mail),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Mail server is too slow')), TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    console.error(error);
    throw new ApiError(502, 'mail_failed', 'The email could not be sent. Try again later.');
  } finally {
    clearTimeout(timer);
    void socket?.close().catch(() => undefined);
  }
}
