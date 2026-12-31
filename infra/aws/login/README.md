# Sign-in style

`login.mjs` gives Cognito's managed sign-in pages the Aprovan look. Every app
shares one style and supplies only its own title and logo.

| App | Title | Used by | Pool |
| --- | --- | --- | --- |
| `aprovan` | Aprovan | homepage, Lab, Workspace, Registry | shared Aprovan pool |
| `laurelin` | Laurelin | Laurelin | shared Aprovan pool |
| `zolvery` | Zolvery | Zolvery | `zolvery-players` |

Aprovan products share one sign-in identity. Add a new product's client to
`aprovan`.

The script changes only the appearance of sign-in pages. It never touches
pools, clients, sign-in providers, or MFA, so authenticator codes and Google
sign-in work as before. The Google button appears on any client that offers
Google, whether that was turned on before or after styling.

## Apply

The script needs Node 20 or later, AWS CLI v2, and credentials that can read
both pools and their clients, read and update sign-in styles, and read the SSM
parameters under `/aprovan/prd/laurelin/`.

```bash
node infra/aws/login/login.mjs apply            # shows what would change
node infra/aws/login/login.mjs apply --yes      # styles every app
node infra/aws/login/login.mjs apply zolvery --yes
node infra/aws/login/login.mjs reset --yes      # back to Cognito's default
```

Changes usually show within a minute. Nobody is signed out. `apply` is safe to
rerun, and it replaces edits made in the Cognito console. The setup and deploy
scripts for these apps leave an existing style alone.

## Change a title or logo

Edit the app's entry in `apps.mjs` and run `apply --yes` again.

- `title` is drawn beside the logo. It can use Latin letters, digits, and
  common punctuation. Long titles shrink to fit, up to about 25 characters.
- `logo` is an SVG file in `logos/` with a `viewBox`. It is also the browser
  tab icon. A square mark works best. Cognito refuses some SVG features, such as `<use>`, and names them
  when `apply` runs.

To check the result first, without AWS:

```bash
node infra/aws/login/login.mjs preview zolvery /tmp/zolvery.svg --title "New name" --logo new.svg
```

`apply` takes the same two options for one app, but the next plain `apply`
restores what `apps.mjs` says.

Colors and corners for every app are in `THEME` in `style.mjs`. The pages are
always light, like the apps behind them.

## A new client

Add an entry to `apps.mjs`, or add a client id to an existing one. Clients are
listed by id, or by an SSM parameter holding one. Laurelin's entry already
includes the client for invitation setup and picks it up on the next `apply`
after that client exists.

The script only restyles clients that already have a style, because creating
one opens a sign-in page. Deploy scripts create the default style. Otherwise:

```bash
aws cognito-idp create-managed-login-branding --region us-east-2 \
  --user-pool-id POOL --client-id ID --use-cognito-provided-values
```

`--client ID` styles a single client, and `--pool POOL` finds it in another
pool. Together they let you try a change in a throwaway pool:

```bash
node infra/aws/login/login.mjs apply aprovan --pool POOL --client ID --yes
```

## Limits

- Cognito fixes the wording, the font, and the tab title "Sign-in". The app's
  name appears only in the image above the form, which screen readers announce
  as "Form logo".
- A client created later keeps the default style until it is added to
  `apps.mjs` and `apply` runs again.

## Test

```bash
node --test infra/aws/login/login.test.mjs
```

The letter outlines in `glyphs.json` come from Inter and are under the SIL
Open Font License in `OFL.txt`.
