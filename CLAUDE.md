# CAN tools website

Static site (HTML, CSS, plain JavaScript modules), no build step. Hosted under `/can/`.

## Structure
- `frame/`: CAN Frame Generator
- `reg_eval/`: CAN Register Evaluator
- `xl_bt/`: CAN XL Bit Timing Configurator
- `sim/`: CAN Bus Simulator
- `menu.js`, `footer.js`, `styles.css`: shared by the pages

## Testing
- Pages use absolute `/can/...` paths, so serve the parent folder:
  `python -m http.server 8766 --bind 127.0.0.1 --directory d:/daten_lokal/GitHub`
- Open `http://localhost:8766/can/`
- Test with Python Playwright (Chromium is installed). Check for console errors and 404s after each change.
- node.js is installed for js tests