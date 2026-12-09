# ResQ-Web — animated dispatcher dashboard (React + Vite)
Frontend for the ResQ-Sim backend: 3D ambulance intro, live Leaflet map, Socket.IO updates.

    npm install
    cp .env.example .env     # set VITE_API_URL if the backend is not on :5001
    npm run dev              # http://localhost:5173

Start the backend first (`npm start` in resq-sim). Login: dispatcher / dispatch123.
"+ Simulate report" posts a test incident using VITE_DEV_API_KEY (dev only).
