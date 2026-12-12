import next from "eslint-config-next";
import { defineConfig } from "eslint/config";

export default defineConfig([
  ...next,
  // Legacy mount-time loads and the vendored animation predate the compiler rules.
  {
    files: ["app/admin/**/*.tsx", "components/{BlurText,MemberNav,CookieBanner,PublicNav}.tsx"],
    rules: { "react-hooks/set-state-in-effect": "warn" },
  },
  {
    files: ["components/{InteractiveBook,InteractiveBackground,BlurText}.tsx"],
    rules: { "react-hooks/refs": "warn" },
  },
  { ignores: [".next/**", "out/**", "next-env.d.ts", "playwright-report/**", "test-results/**"] },
]);
