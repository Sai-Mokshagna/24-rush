# 24 Rush

A real-time multiplayer **24** card game built with **React**, **Vite**, **Node.js**, **Express**, and **Socket.IO**.

## Rules

- Four playing cards are dealt face up from a standard 52-card deck (only server-verified solvable hands are dealt).
- **Card values:** Ace = `1`, 2–10 = printed value, Jack = `11`, Queen = `12`, King = `13`.
- Use **all four cards exactly once** with `+`, `-`, `*`, `/`, and parentheses `( )` to make **24**.
- Exact rational (fraction) arithmetic is used on the server, so expressions like `6 / (1 - 3 / 4) = 24` are scored accurately.
- 2–8 players per room, **5 rounds × 60 seconds** each. First valid submission earns 1 point and ends the round. If time runs out, a valid solution is revealed before advancing automatically.

## Local Development & Running

```bash
# Install dependencies
npm install

# Run development mode (Express + Socket.IO on :3000, Vite dev server on :5173)
npm run dev

# Run unit and multiplayer integration tests
npm test

# Build frontend and run unified production server (serves frontend + Socket.IO on :3000)
npm run build
npm start
```

Open `http://localhost:3000` in production mode (or `http://localhost:5173` in dev mode).

## Deployment (Render)

This repository includes a [`render.yaml`](./render.yaml) Blueprint configuration:

- **Runtime:** Node
- **Build Command:** `npm install --include=dev && npm run build`
- **Start Command:** `npm start`
- **Health Check Path:** `/api/health`

## Tips & Tricks (Easy → Expert)

- **Easy:** Aim for factor pairs `4 × 6`, `3 × 8`, `2 × 12`, or `1 × 24` (e.g. `(7 - 3) × (8 - 2) = 24`).
- **Medium:** Use face cards (`J=11`, `Q=12`, `K=13`, `A=1`) as anchors (`12 × 2`, `13 + 11`) or divide down (`12 / 3 = 4`).
- **Hard:** Overshoot to `48`, `72`, or `96` and divide back down: `(6 × 8) / 2 = 24`.
- **Expert (Fraction Tricks):** Pick `N` dividing 24 and build `N / 24` with the other 3 cards:
  - `6 / (1 - 3 / 4) = 24`
  - `8 / (3 - 8 / 3) = 24`
  - `4 / (1 - 5 / 6) = 24`
  - `(5 - 1 / 5) × 5 = 24`

To deploy on Render:
1. Push this repository to GitHub.
2. In the Render Dashboard, choose **New + → Blueprint** (or **Web Service**) and connect this repository.
3. Render reads `render.yaml`, builds the React frontend into `dist/`, and starts the Express + Socket.IO server on `PORT`.
