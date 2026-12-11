"use client";

import { motion, useReducedMotion } from "framer-motion";
import { BarChart3, Calendar, Target } from "lucide-react";

const groups = [
  {
    number: "01",
    title: "Запись и доступ",
    icon: Calendar,
    features: ["Онлайн-бронирование", "Автоматический доступ"],
  },
  {
    number: "02",
    title: "Тренировка с роботом",
    icon: Target,
    features: ["Умный робот для тренировок", "Индивидуальные режимы подачи", "Автоматический сбор мячей"],
  },
  {
    number: "03",
    title: "Игра и прогресс",
    icon: BarChart3,
    features: ["Парная игра и спарринги", "Турниры выходного дня", "Личная статистика", "Поддержка тренера"],
  },
];

export default function Benefits() {
  const prefersReducedMotion = useReducedMotion() ?? false;

  return (
    <section id="features" className="studio-section studio-benefits">
      <div className="studio-container">
        <motion.div
          className="studio-benefits__heading"
          initial={prefersReducedMotion ? false : { opacity: 0, y: 22 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.3 }}
          transition={{ duration: prefersReducedMotion ? 0 : 0.65, ease: [0.22, 1, 0.36, 1] }}
        >
          <div className="studio-section-heading__main">
            <div className="studio-eyebrow">
              <span className="studio-eyebrow__index">03</span>
              Возможности PongLab
            </div>
            <h2>Всё для тренировки — в одном ритме</h2>
          </div>
          <p>Подберите тариф под свои цели и уровень подготовки.</p>
        </motion.div>

        <div className="studio-benefits__grid">
          {groups.map((group, index) => {
            const Icon = group.icon;

            return (
              <motion.article
                key={group.number}
                className="studio-benefit-card"
                initial={prefersReducedMotion ? false : { opacity: 0, y: 26 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, amount: 0.22 }}
                transition={{
                  duration: prefersReducedMotion ? 0 : 0.62,
                  delay: prefersReducedMotion ? 0 : index * 0.1,
                  ease: [0.22, 1, 0.36, 1],
                }}
                whileHover={prefersReducedMotion ? undefined : { y: -6, transition: { duration: 0.24 } }}
              >
                <div className="studio-benefit-card__top">
                  <span className="studio-benefit-card__number">{group.number}</span>
                  <span className="studio-benefit-card__icon" aria-hidden="true">
                    <Icon size={20} strokeWidth={1.6} />
                  </span>
                </div>
                <h3>{group.title}</h3>
                <ul>
                  {group.features.map((feature) => (
                    <li key={feature}>
                      <span className="studio-benefit-card__bullet" aria-hidden="true" />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
                <span className="studio-benefit-card__index" aria-hidden="true">{group.number}</span>
              </motion.article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
