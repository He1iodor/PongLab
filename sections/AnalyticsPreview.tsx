"use client";

import { motion, useReducedMotion } from "framer-motion";

export default function AnalyticsPreview() {
  const prefersReducedMotion = useReducedMotion() ?? false;

  return (
    <section id="analytics" className="studio-section studio-analytics">
      <div className="studio-container studio-analytics__layout">
        <motion.div
          className="studio-analytics__copy"
          initial={prefersReducedMotion ? false : { opacity: 0, x: -24 }}
          whileInView={{ opacity: 1, x: 0 }}
          viewport={{ once: true, amount: 0.3 }}
          transition={{ duration: prefersReducedMotion ? 0 : 0.68, ease: [0.22, 1, 0.36, 1] }}
        >
          <div className="studio-eyebrow">
            <span className="studio-eyebrow__index">02</span>
            После тренировки
          </div>
          <h2>Личная статистика</h2>
          <p>Анализируйте статистику и результаты каждой тренировки.</p>
        </motion.div>

        <motion.div
          className="studio-analytics__panel"
          initial={prefersReducedMotion ? false : { opacity: 0, y: 28, scale: 0.985 }}
          whileInView={{ opacity: 1, y: 0, scale: 1 }}
          viewport={{ once: true, amount: 0.25 }}
          transition={{ duration: prefersReducedMotion ? 0 : 0.76, delay: prefersReducedMotion ? 0 : 0.1, ease: [0.22, 1, 0.36, 1] }}
        >
          <div className="studio-analytics__panel-head">
            <div>
              <span className="studio-analytics__brand">PongLab / Отчёт</span>
              <h3>Личная статистика</h3>
            </div>
            <span className="studio-analytics__period">
              <i aria-hidden="true" />
              После тренировки
            </span>
          </div>

          <div className="studio-analytics__chart">
            <div className="studio-analytics__chart-grid" aria-hidden="true" />
            <svg
              viewBox="0 0 760 300"
              className="studio-analytics__svg"
              role="img"
              aria-label="Декоративная иллюстрация анализа тренировки"
            >
              <defs>
                <linearGradient id="studio-chart-line" x1="0" x2="1" y1="0" y2="0">
                  <stop offset="0%" stopColor="#b89b4d" />
                  <stop offset="52%" stopColor="#eadb8a" />
                  <stop offset="100%" stopColor="#f4edcf" />
                </linearGradient>
                <linearGradient id="studio-chart-fill" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor="#d8c266" stopOpacity="0.24" />
                  <stop offset="100%" stopColor="#d8c266" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path d="M0 238 C55 226 66 182 117 194 S194 239 242 174 S322 207 365 146 S440 180 494 115 S574 141 620 96 S698 90 760 42 L760 300 L0 300 Z" fill="url(#studio-chart-fill)" />
              <motion.path
                d="M0 238 C55 226 66 182 117 194 S194 239 242 174 S322 207 365 146 S440 180 494 115 S574 141 620 96 S698 90 760 42"
                fill="none"
                stroke="url(#studio-chart-line)"
                strokeLinecap="round"
                strokeWidth="4"
                initial={prefersReducedMotion ? false : { pathLength: 0, opacity: 0.45 }}
                whileInView={{ pathLength: 1, opacity: 1 }}
                viewport={{ once: true, amount: 0.65 }}
                transition={{ duration: prefersReducedMotion ? 0 : 1.65, delay: prefersReducedMotion ? 0 : 0.2, ease: "easeOut" }}
              />
              <circle cx="620" cy="96" r="18" fill="#e6d47d" fillOpacity="0.14" />
              <motion.circle
                cx="620"
                cy="96"
                r="7"
                fill="#f2e7b1"
                initial={prefersReducedMotion ? false : { scale: 0.7, opacity: 0.7 }}
                whileInView={{ scale: 1, opacity: 1 }}
                viewport={{ once: true, amount: 0.65 }}
                transition={{ duration: prefersReducedMotion ? 0 : 0.42, delay: prefersReducedMotion ? 0 : 1, type: "spring", stiffness: 260, damping: 17 }}
                style={{ transformBox: "fill-box", transformOrigin: "center" }}
              />
            </svg>
          </div>

          <div className="studio-analytics__labels">
            <span>Техника</span>
            <span>Скорость реакции</span>
            <span>Качество выполнения</span>
          </div>
        </motion.div>
      </div>
    </section>
  );
}
