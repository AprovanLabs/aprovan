// The apps that use the shared sign-in style. See README.md.
// Clients are recognized only by id, because a client's name proves nothing.

const APROVAN = "us-east-2_UpYsoGwyU";
const ZOLVERY = "us-east-2_xu3V9tzku";

/**
 * title    shown beside the logo
 * logo     an SVG in logos/, also used for the browser tab
 * pool     the Cognito user pool
 * clients  client ids, or SSM parameters that hold one. A parameter that
 *          doesn't exist is skipped
 */
export const APPS = {
  // One sign-in for every Aprovan product.
  aprovan: {
    title: "Aprovan",
    logo: "aprovan.svg",
    pool: APROVAN,
    clients: [
      "49ooe721dansgl0vjej2925al5", // homepage and Lab
      "51vehsmf7pvm26nusnjkaei1hk", // Workspace
      "7mmq63r7f4dvcnqh5f58ekf958", // Workspace's earlier address
      "2136pppqfqbebhmhp1njnem648", // Registry
    ],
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
