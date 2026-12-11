import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        home: resolve(root, "index.html"),
        about: resolve(root, "about.html"),
        contact: resolve(root, "contact.html"),
        privacy: resolve(root, "privacy-policy.html"),
        terms: resolve(root, "terms-and-conditions.html"),
      },
    },
  },
});
