# SnakeCity Study Material Bridge

This optional Manifest V3 extension connects the existing SnakeCity reader to the user’s own ChatGPT, Gemini, or Copilot login.

1. Open `chrome://extensions`.
2. Enable Developer mode.
3. Choose **Load unpacked** and select this directory.
4. Open a PDF/document in SnakeCity, choose an AI button, then review and insert the material in the assistant page.

The bridge never auto-submits prompts. It only stores material after the user clicks an AI handoff button, shows an explicit insertion panel, and requires a second click before putting text into the assistant composer. API keys and passwords are never requested or stored.
