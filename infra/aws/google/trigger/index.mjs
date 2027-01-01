// Pre sign-up trigger of the shared user pool. Cognito calls it before it
// would create a user for someone signing in through another provider.
// Nobody gets a new account that way. A Google account is linked to the
// existing account with the same verified email, but only when an operator
// put that account in the `google` group. See ../README.md.

export const GROUP = "google";
const REFUSED = "This Google account can't sign in here. Use your password or ask an administrator.";

const attr = (user, name) => user.Attributes?.find((a) => a.Name === name)?.Value;
const verified = (v) => v === true || v === "true";
const norm = (email) => String(email ?? "").trim().toLowerCase();

export function gate(idp, log = console.log) {
  const refuse = (why) => {
    log(JSON.stringify({ refused: why }));
    throw new Error(REFUSED);
  };
  return async (event) => {
    if (event.triggerSource === "PreSignUp_AdminCreateUser" || event.triggerSource === "PreSignUp_SignUp") return event;
    if (event.triggerSource !== "PreSignUp_ExternalProvider") refuse("unexpected trigger");
    const subject = /^google_(\d{1,64})$/i.exec(event.userName ?? "")?.[1];
    if (!subject) refuse("provider is not Google");
    const given = event.request?.userAttributes ?? {};
    const email = norm(given.email);
    if (!email || !verified(given.email_verified)) refuse("Google did not verify the email");

    const UserPoolId = event.userPoolId;
    const members = [];
    let NextToken;
    do {
      const page = await idp.members({ UserPoolId, GroupName: GROUP, Limit: 60, ...(NextToken && { NextToken }) });
      members.push(...(page.Users ?? []));
      NextToken = page.NextToken;
    } while (NextToken);

    const found = members.filter((u) => norm(attr(u, "email")) === email);
    if (found.length !== 1) refuse(found.length ? "several accounts share the email" : "not allowed");
    const [user] = found;
    if (!user.Enabled || user.UserStatus !== "CONFIRMED") refuse("account is not active");
    if (!verified(attr(user, "email_verified"))) refuse("account email is not verified");
    const linked = JSON.parse(attr(user, "identities") ?? "[]");
    // Cognito may call again after a slow answer.
    if (linked.length === 1 && linked[0].providerName === "Google" && linked[0].userId === subject) return event;
    if (linked.length) refuse("account is already linked");

    await idp.link({
      UserPoolId,
      DestinationUser: { ProviderName: "Cognito", ProviderAttributeValue: user.Username },
      SourceUser: { ProviderName: "Google", ProviderAttributeName: "Cognito_Subject", ProviderAttributeValue: subject },
    });
    log(JSON.stringify({ linked: attr(user, "sub") }));
    return event;
  };
}

let run;
export async function handler(event) {
  if (!run) {
    // Provided by the Lambda runtime.
    const sdk = await import("@aws-sdk/client-cognito-identity-provider");
    const client = new sdk.CognitoIdentityProviderClient({});
    run = gate({
      members: (input) => client.send(new sdk.ListUsersInGroupCommand(input)),
      link: (input) => client.send(new sdk.AdminLinkProviderForUserCommand(input)),
    });
  }
  return run(event);
}
