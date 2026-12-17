import "@fontsource-variable/vazirmatn";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { createApi } from "./api.js";
import { applyTheme, savedTheme } from "./theme.js";

applyTheme(savedTheme());

const root = document.getElementById("root");
if (!root) throw new Error("#root is missing");

createApi().then((api) => {
  createRoot(root).render(
    <StrictMode>
      <App api={api} />
    </StrictMode>,
  );
});
