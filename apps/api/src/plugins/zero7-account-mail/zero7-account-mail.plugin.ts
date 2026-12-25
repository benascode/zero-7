import { readFileSync } from 'node:fs';
import type { OnApplicationBootstrap } from '@nestjs/common';
import {
  AccountRegistrationEvent,
  AdministratorInvitedEvent,
  AdministratorPasswordResetEvent,
  EventBus,
  IdentifierChangeRequestEvent,
  JobQueueService,
  Logger,
  PasswordResetEvent,
  PluginCommonModule,
  type RequestContext,
  type User,
  VendurePlugin,
} from '@vendure/core';
import { env, IS_DEV } from '../../env';
import {
  accountMail,
  accountMailInput,
  accountMailJob,
  type AccountMailJob,
  type AccountMailKind,
} from './account-mail';
import { createMailer, PermanentMailError } from './mailer';

const loggerCtx = 'Zero7AccountMail';

/**
 * Account e-mails with one-time tokens (verification, password reset, address change,
 * back office reset and invite). They stay in the commerce service: the tokens must not
 * travel through the event stream (ADR-0008); order mails come from the notification
 * service.
 *
 * Blocking event handlers queue the job inside the request's own transaction: a token is
 * only stored together with the job that mails it. The worker renders and sends the mail
 * and retries with back-off (database job queue, ADR-0011).
 */
@VendurePlugin({
  imports: [PluginCommonModule],
  compatibility: '^3.0.0',
})
export class Zero7AccountMailPlugin implements OnApplicationBootstrap {
  constructor(
    private readonly eventBus: EventBus,
    private readonly jobQueues: JobQueueService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const send = createMailer({
      host: env.EMAIL_DISABLED ? undefined : env.SMTP_HOST,
      port: env.SMTP_PORT,
      user: env.SMTP_USER,
      password: env.SMTP_PASSWORD,
      from: env.EMAIL_FROM,
      requireTls: !IS_DEV,
      // The path comes from the operator's configuration (env.ts), not from user input
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      ...(env.SMTP_TLS_CA_FILE ? { ca: readFileSync(env.SMTP_TLS_CA_FILE, 'utf8') } : {}),
    });
    const urls = { shopUrl: env.SHOP_URL, apiUrl: env.PUBLIC_API_URL };
    const queue = await this.jobQueues.createQueue<AccountMailJob>({
      name: 'zero7-account-mail',
      process: async (job) => {
        const input = accountMailInput(job.data);
        if (!input) return;
        const mail = accountMail(input, urls);
        try {
          if (!(await send(mail))) {
            Logger.info(`${input.kind}: no SMTP server set, not sent`, loggerCtx);
          }
        } catch (err) {
          // Unknown address: done, a retry cannot deliver it.
          if (err instanceof PermanentMailError)
            Logger.warn(`${input.kind}: ${err.message}`, loggerCtx);
          else throw err;
        }
      },
    });

    const add = async (
      ctx: RequestContext,
      kind: AccountMailKind,
      to: string | null | undefined,
      token: string | null | undefined,
      expiresAt?: Date,
    ) => {
      // No token (verification switched off, account already verified) or no address.
      if (!to || !token) return;
      await queue.add(
        accountMailJob({ kind, to, token, languageCode: ctx.languageCode, expiresAt }),
        { ctx, retries: 8 },
      );
    };
    const native = (u: User) => u.getNativeAuthenticationMethod(false);

    this.eventBus.registerBlockingEventHandler({
      id: 'zero7-account-mail-verify',
      event: AccountRegistrationEvent,
      // Like Vendure's own handler: only accounts with a password login, sent to the user.
      handler: (e) =>
        native(e.user)?.identifier
          ? add(e.ctx, 'verify-account', e.user.identifier, native(e.user)?.verificationToken)
          : undefined,
    });
    this.eventBus.registerBlockingEventHandler({
      id: 'zero7-account-mail-reset',
      event: PasswordResetEvent,
      handler: (e) =>
        add(e.ctx, 'reset-password', e.user.identifier, native(e.user)?.passwordResetToken),
    });
    this.eventBus.registerBlockingEventHandler({
      id: 'zero7-account-mail-email-change',
      event: IdentifierChangeRequestEvent,
      handler: (e) => {
        const method = native(e.user);
        return add(
          e.ctx,
          'confirm-email-change',
          method?.pendingIdentifier,
          method?.identifierChangeToken,
        );
      },
    });
    this.eventBus.registerBlockingEventHandler({
      id: 'zero7-account-mail-admin-reset',
      event: AdministratorPasswordResetEvent,
      handler: (e) =>
        add(
          e.ctx,
          'admin-reset-password',
          e.administrator.emailAddress,
          native(e.user)?.passwordResetToken,
        ),
    });
    this.eventBus.registerBlockingEventHandler({
      id: 'zero7-account-mail-admin-invite',
      event: AdministratorInvitedEvent,
      handler: (e) =>
        add(
          e.ctx,
          'admin-invite',
          e.administrator.emailAddress,
          native(e.user)?.verificationToken,
          e.expiresAt,
        ),
    });
  }
}
