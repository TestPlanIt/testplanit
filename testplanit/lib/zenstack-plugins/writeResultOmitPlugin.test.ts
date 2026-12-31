import { describe, expect, it } from "vitest";

import { withoutOmittedFields } from "./writeResultOmitPlugin";

const userRow = () => ({
  id: "u1",
  name: "Ada",
  email: "ada@example.test",
  password: "hash",
  emailVerifToken: "token",
  twoFactorSecret: "secret",
  twoFactorBackupCodes: "codes",
});

describe("withoutOmittedFields", () => {
  it.each(["create", "update", "upsert", "delete"])(
    "takes the hidden fields out of the row a %s returns",
    (operation) => {
      const result = withoutOmittedFields(
        "User",
        operation,
        { where: { id: "u1" }, data: { name: "Ada" } },
        userRow()
      );

      expect(result).toEqual({
        id: "u1",
        name: "Ada",
        email: "ada@example.test",
      });
    }
  );

  it("takes them out when the caller selected other fields", () => {
    const result = withoutOmittedFields(
      "User",
      "update",
      { where: { id: "u1" }, data: {}, select: { id: true } },
      userRow()
    );

    expect(result).not.toHaveProperty("password");
    expect(result).not.toHaveProperty("emailVerifToken");
    expect(result).not.toHaveProperty("twoFactorSecret");
    expect(result).not.toHaveProperty("twoFactorBackupCodes");
    expect(result).toHaveProperty("id", "u1");
  });

  it("keeps a hidden field the caller selected", () => {
    const result = withoutOmittedFields(
      "User",
      "update",
      { where: { id: "u1" }, data: {}, select: { id: true, password: true } },
      userRow()
    );

    expect(result).toHaveProperty("password", "hash");
    expect(result).not.toHaveProperty("emailVerifToken");
  });

  it("keeps a hidden field the caller asked not to omit", () => {
    const result = withoutOmittedFields(
      "User",
      "update",
      { where: { id: "u1" }, data: {}, omit: { password: false } },
      userRow()
    );

    expect(result).toHaveProperty("password", "hash");
    expect(result).not.toHaveProperty("twoFactorSecret");
  });

  it.each(["createManyAndReturn", "updateManyAndReturn"])(
    "cleans every row of a %s",
    (operation) => {
      const result = withoutOmittedFields("User", operation, { data: [] }, [
        userRow(),
        userRow(),
      ]);

      expect(result).toHaveLength(2);
      for (const row of result) {
        expect(row).not.toHaveProperty("password");
        expect(row).toHaveProperty("email");
      }
    }
  );

  it("does not change the row it was given", () => {
    const row = userRow();

    withoutOmittedFields("User", "update", {}, row);

    expect(row.password).toBe("hash");
  });

  it.each(["findUnique", "findMany", "findFirst", "count", "updateMany"])(
    "leaves the result of %s alone",
    (operation) => {
      const row = userRow();

      expect(withoutOmittedFields("User", operation, {}, row)).toBe(row);
    }
  );

  it("leaves a model without hidden fields alone", () => {
    const row = { id: 1, name: "Tester" };

    expect(withoutOmittedFields("Roles", "update", {}, row)).toBe(row);
  });

  it("passes null and other non-rows through", () => {
    expect(withoutOmittedFields("User", "delete", {}, null)).toBeNull();
    expect(withoutOmittedFields("User", "update", {}, 3)).toBe(3);
  });

  it("covers the other models that store a secret", () => {
    expect(
      withoutOmittedFields(
        "ShareLink",
        "update",
        {},
        { id: "s1", passwordHash: "hash", title: "Report" }
      )
    ).toEqual({ id: "s1", title: "Report" });
    expect(
      withoutOmittedFields(
        "Integration",
        "upsert",
        {},
        { id: 1, name: "Jira", credentials: { encrypted: "x" } }
      )
    ).toEqual({ id: 1, name: "Jira" });
  });
});
