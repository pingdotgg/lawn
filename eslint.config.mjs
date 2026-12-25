import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "app/routeTree.gen.ts", "convex/_generated/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-empty-object-type": "off",
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["*/_generated/server"],
              importNames: ["mutation", "internalMutation"],
              message: "Import mutation builders from convex/functions.ts so search triggers run.",
            },
          ],
        },
      ],
    },
  },
);
