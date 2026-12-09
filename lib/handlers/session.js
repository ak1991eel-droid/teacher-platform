import { configured, isTeacher } from '../core.js';

export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ configured: configured(), teacher: isTeacher(req) });
}
