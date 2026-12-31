const PURPLE = "#7c3aed";

export interface ActionEmail {
  heading: string;
  intro: string;
  buttonLabel: string;
  url: string;
  /** A code the recipient can type where the link cannot be opened. */
  code?: { intro: string; value: string };
  copyPasteIntro: string;
  notice: string;
  closingLine: string;
}

/** The HTML body shared by every mail that asks its recipient to open one link. */
export function renderActionEmail(mail: ActionEmail): string {
  const lines = [
    `<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">`,
    `  <h2 style="color: #333;">${mail.heading}</h2>`,
    `  <p>${mail.intro}</p>`,
    `  <a href="${mail.url}" style="display: inline-block; background-color: ${PURPLE}; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; margin: 16px 0;">${mail.buttonLabel}</a>`,
    ...(mail.code
      ? [
          `  <p style="color: #666; font-size: 14px;">${mail.code.intro}</p>`,
          `  <p style="font-size: 28px; font-weight: bold; letter-spacing: 4px; font-family: monospace; color: #333; background-color: #f3f0ff; padding: 12px 16px; border-radius: 6px; display: inline-block;">${mail.code.value}</p>`,
        ]
      : []),
    `  <p style="color: #666; font-size: 14px;">${mail.copyPasteIntro}</p>`,
    `  <p style="color: #666; font-size: 14px; word-break: break-all;">${mail.url}</p>`,
    `  <p style="color: #666; font-size: 14px; background-color: #f3f0ff; border-left: 3px solid ${PURPLE}; padding: 12px 16px; border-radius: 4px; margin: 24px 0;">${mail.notice}</p>`,
    `  <p style="color: #999; font-size: 12px; margin-top: 32px;">${mail.closingLine}</p>`,
    `</div>`,
  ];
  return `\n    ${lines.join("\n    ")}\n  `;
}
