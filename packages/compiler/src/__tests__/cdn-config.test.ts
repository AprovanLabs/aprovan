import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_CDN_BASE,
  formatUnresolvedDependencyError,
  getCdnBaseUrl,
  setCdnBaseUrl,
  toEsmShUrl,
} from "../cdn-config.js";

describe("cdn-config", () => {
  afterEach(() => {
    setCdnBaseUrl(DEFAULT_CDN_BASE);
  });

  it("setCdnBaseUrl points toEsmShUrl at another host", () => {
    setCdnBaseUrl("http://127.0.0.1:9/esm");
    expect(getCdnBaseUrl()).toBe("http://127.0.0.1:9/esm");
    expect(toEsmShUrl("react", "18")).toBe("http://127.0.0.1:9/esm/react@18");
  });

  it("leaves the public default in place until overridden", () => {
    expect(getCdnBaseUrl()).toBe(DEFAULT_CDN_BASE);
    expect(toEsmShUrl("clsx", "2.0.0")).toBe("https://esm.sh/clsx@2.0.0");
  });

  it("names an unresolvable dependency", () => {
    expect(formatUnresolvedDependencyError("left-pad@1.3.0")).toBe(
      "Unresolvable dependency: left-pad@1.3.0",
    );
  });

  it("keeps version in the specifier — different versions are distinct URLs", () => {
    expect(toEsmShUrl("lodash", "4.17.21")).not.toBe(
      toEsmShUrl("lodash", "4.17.20"),
    );
  });
});
