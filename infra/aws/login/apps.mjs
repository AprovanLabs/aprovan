// The apps that use the shared sign-in style. See README.md.
// Clients are recognized only by id, because a client's name proves nothing.

const APROVAN = "us-east-2_UpYsoGwyU";
const ZOLVERY = "us-east-2_xu3V9tzku";

/**
 * title    shown beside the logo
 * logo     an SVG in logos/
 * icon     optional SVG for the browser tab, when it differs from the logo
 * pool     the Cognito user pool
 * clients  client ids, or SSM parameters that hold one. A parameter that
 *          doesn't exist is skipped
 */
export const APPS = {
  workspace: {
    title: "Aprovan Workspace",
    logo: "aprovan.svg",
    icon: "aprovan-icon.svg",
    pool: APROVAN,
    clients: ["51vehsmf7pvm26nusnjkaei1hk"],
  },
  laurelin: {
    title: "Laurelin",
    logo: "laurelin.svg",
    pool: APROVAN,
    clients: [
      "/aprovan/prd/laurelin/cognito-client-id",
      // The client for setting up an authenticator after an invitation.
      "/aprovan/prd/laurelin/cognito-setup-client-id",
    ],
  },
  zolvery: {
    title: "Zolvery",
    logo: "zolvery.svg",
    pool: ZOLVERY,
    clients: ["5aue3m1rgeml517gir7d61vopi"],
  },
};
