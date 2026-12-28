import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import cors from 'cors';
import routes from './routes';

const app = express();
const PORT = process.env.PORT || 4000;

// The receive list carries one ID and version per payment and can exceed the 100kb default.
app.use('/api/employee-payments/receive', express.json({ limit: '1mb' }));
app.use(express.json());
app.use(cors({ origin: process.env.CLIENT_ORIGIN || '*' }));

app.use('/api', routes);

app.get('/', (_req, res) => res.json({ ok: true, message: 'API running' }));

// Liveness probe — no auth, no DB dependency. Not `/healthz`: Cloud Run reserves paths ending in "z".
app.get('/health', (_req, res) => res.status(200).json({ status: 'ok' }));

app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
