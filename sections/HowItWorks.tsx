"use client";

import { motion, useReducedMotion } from "framer-motion";
import { ArrowDownRight, BarChart3, CircleDot } from "lucide-react";

const steps = [
  {
    number: "01",
    title: "Робот подает мячи",
    text: "Автоматическая подача с регулируемой скоростью, вращением и траекторией.",
    icon: CircleDot,
  },
  {
    number: "02",
    title: "AI анализирует удары",
    text: "Система отслеживает технику, скорость реакции и качество выполнения.",
    icon: ArrowDownRight,
  },
  {
    number: "03",
    title: "Получай рекомендации",
    text: "После тренировки получаешь персональную аналитику и план улучшений.",
    icon: BarChart3,
  },
];

export default function HowItWorks() {
  const prefersReducedMotion = useReducedMotion() ?? false;

  return (
    <section id="how-it-works" className="studio-section studio-how">
      <div className="studio-container">
        <motion.div
          className="studio-section-heading studio-how__heading"
          initial={prefersReducedMotion ? false : { opacity: 0, y: 22 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.3 }}
          transition={{ duration: prefersReducedMotion ? 0 : 0.65, ease: [0.22, 1, 0.36, 1] }}
        >
          <div className="studio-section-heading__main">
            <div className="studio-eyebrow">
              <span className="studio-eyebrow__index">01</span>
              Как это работает
            </div>
            <h2>Тренировка нового поколения</h2>
          </div>
          <p>Робот, аналитика и искусственный интеллект работают вместе, чтобы ускорить твой прогресс.</p>
        </motion.div>

        <div className="studio-how__timeline" aria-hidden="true">
          <span />
        </div>

        <div className="studio-how__grid">
          {steps.map((step, index) => {
            const Icon = step.icon;

            return (
              <motion.article
                key={step.number}
                className="studio-step"
                initial={prefersReducedMotion ? false : { opacity: 0, y: 28 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, amount: 0.24 }}
                transition={{
                  duration: prefersReducedMotion ? 0 : 0.64,
                  delay: prefersReducedMotion ? 0 : index * 0.1,
                  ease: [0.22, 1, 0.36, 1],
                }}
                whileHover={prefersReducedMotion ? undefined : { y: -7, transition: { duration: 0.24 } }}
              >
                <div className="studio-step__top">
                  <span className="studio-step__number">{step.number}</span>
                  <span className="studio-step__icon" aria-hidden="true">
                    <Icon size={20} strokeWidth={1.6} />
                  </span>
                </div>
                <div className="studio-step__body">
                  <h3>{step.title}</h3>
                  <p>{step.text}</p>
                </div>
                <span className="studio-step__corner" aria-hidden="true" />
              </motion.article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
