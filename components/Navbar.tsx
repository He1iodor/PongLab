
"use client";

import Link from "next/link";
import Image from "next/image";
import PersonalAccountModal from "@/components/PersonalAccountModal";
import HowItWorksModal from "@/components/HowItWorksModal";
import WhyPongLabModal from "@/components/WhyPongLabModal";
import TariffsModal from "@/components/tariffs/TariffsModal";
import { useEffect, useState } from "react";
import { Menu, X } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import AnimatedButtonContent from "@/components/AnimatedButtonContent";

const navItems = [
  { title: "Принцип работы", href: "/how-it-works" },
  { title: "Эффективность", href: "/why-effective" },
  { title: "Тарифы", href: "/pricing" },
  { title: "Аналитика", href: "/analytics" },
  { title: "FAQ", href: "/faq" },
];

export default function Navbar() {
  const [scrolled, setScrolled] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [howItWorksOpen, setHowItWorksOpen] = useState(false);
  const [whyOpen, setWhyOpen] = useState(false);
  const [tariffsOpen, setTariffsOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const prefersReducedMotion = useReducedMotion() ?? false;

  useEffect(() => {
    const handler = () => {
      setScrolled(window.scrollY > 40);
    };

    window.addEventListener("scroll", handler);
    return () => window.removeEventListener("scroll", handler);
  }, []);

  const openAccount = () => {
    setMobileOpen(false);
    setAccountOpen(true);
  };

  const openTariffs = () => {
    setMobileOpen(false);
    setTariffsOpen(true);
  };

  return (
    <>
      <motion.header className="fixed top-0 left-0 z-50 flex w-full justify-center slide-rotate-hor-top">
        <div
          className={`
            flex w-[94%] max-w-[1450px]
            items-center justify-between
            rounded-[30px] border
            transition-all duration-500
            ${
              scrolled
                ? `
                  px-4 py-3 sm:px-6
                  border-white/10
                  bg-[rgba(21,21,15,.88)]
                  backdrop-blur-2xl
                  shadow-[0_10px_60px_rgba(215,194,104,.13)]
                `
                : `
                  px-4 py-4 sm:px-8
                  border-white/5
                  bg-[rgba(14,14,10,.72)]
                  backdrop-blur-xl
                  shadow-[0_10px_40px_rgba(0,0,0,.35)]
                `
            }
          `}
        >
          {/* Логотип */}
          <Link
            href="/"
            aria-label="PongLab — главная"
            onClick={() => setMobileOpen(false)}
            className="shrink-0"
          >
            <Image
              src="/logotext.png"
              alt="PongLab"
              width={200}
              height={60}
              priority
              className="h-auto w-[130px] sm:w-[160px] lg:w-[200px]"
            />
          </Link>

          {/* Навигация на компьютере */}
          <nav className="hidden items-center gap-10 lg:flex">
            {navItems.map((item) => {
              if (item.href === "/how-it-works") {
                return (
                  <button
                    key={item.href}
                    type="button"
                    onClick={() => setHowItWorksOpen(true)}
                    className="
                      relative text-sm text-white/70
                      transition-all duration-300 hover:text-white
                      group
                    "
                  >
                    {item.title}
                    <span className="absolute -bottom-2 left-0 h-[2px] w-0 bg-[#D7C268] transition-all duration-300 group-hover:w-full" />
                  </button>
                );
              }

              if (item.href === "/why-effective") {
                return (
                  <button
                    key={item.href}
                    type="button"
                    onClick={() => setWhyOpen(true)}
                    className="
                      relative text-sm text-white/70
                      transition-all duration-300 hover:text-white
                      group
                    "
                  >
                    {item.title}
                    <span className="absolute -bottom-2 left-0 h-[2px] w-0 bg-[#D7C268] transition-all duration-300 group-hover:w-full" />
                  </button>
                );
              }

              if (item.href === "/pricing") {
                return (
                  <button
                    key={item.href}
                    type="button"
                    onClick={openTariffs}
                    className="
                      relative text-sm text-white/70
                      transition-all duration-300 hover:text-white
                      group
                    "
                  >
                    {item.title}
                    <span className="absolute -bottom-2 left-0 h-[2px] w-0 bg-[#D7C268] transition-all duration-300 group-hover:w-full" />
                  </button>
                );
              }

              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className="
                    relative text-sm text-white/70
                    transition-all duration-300 hover:text-white
                    group
                  "
                >
                  {item.title}
                  <span className="absolute -bottom-2 left-0 h-[2px] w-0 bg-[#D7C268] transition-all duration-300 group-hover:w-full" />
                </Link>
              );
            })}
          </nav>

          {/* Правая часть шапки */}
          <div className="flex shrink-0 items-center gap-2 sm:gap-4">
            <div className="hidden items-center gap-2 xl:flex">
              <div className="h-2.5 w-2.5 animate-pulse rounded-full bg-green-400" />
              <span className="text-xs text-white/60">
                Система онлайн
              </span>
            </div>

            {/* Кнопка личного кабинета на компьютере */}
            <button
              type="button"
              onClick={openAccount}
              className="hidden md:inline-flex ponglab-button items-center justify-center text-sm font-semibold"
            >
              <AnimatedButtonContent>Личный кабинет</AnimatedButtonContent>
            </button>

            {/* Кнопка меню на планшете и телефоне */}
            <button
              type="button"
              aria-label="Открыть меню"
              aria-expanded={mobileOpen}
              onClick={() => setMobileOpen(true)}
              className="
                mobile-menu-toggle flex h-11 w-11 items-center justify-center
                rounded-xl border lg:hidden
              "
            >
              <Menu size={22} className="text-[#F0DF87]" />
            </button>
          </div>
        </div>
      </motion.header>

      {/* Мобильное меню */}
      <AnimatePresence>
      {mobileOpen && (
        <motion.div
          key="mobile-navigation"
          initial={prefersReducedMotion ? false : { opacity: 0, y: -14 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -14 }}
          transition={{ duration: prefersReducedMotion ? 0 : 0.24, ease: "easeOut" }}
          className="fixed inset-0 z-[100] flex flex-col overflow-y-auto bg-[#0b0b08] text-white"
        >
          <div className="flex items-center justify-between p-5 sm:p-6">
            <Link
              href="/"
              onClick={() => setMobileOpen(false)}
              aria-label="PongLab — главная"
            >
              <Image
                src="/logotext.png"
                alt="PongLab"
                width={160}
                height={48}
                className="h-auto w-[140px]"
              />
            </Link>

            <button
              type="button"
              aria-label="Закрыть меню"
              onClick={() => setMobileOpen(false)}
              className="
                mobile-menu-toggle flex h-11 w-11 items-center justify-center
                rounded-xl border
              "
            >
              <X size={22} className="text-[#F0DF87]" />
            </button>
          </div>

          <nav className="flex flex-col gap-7 px-6 pb-10 pt-5 text-xl sm:px-8">
            {navItems.map((item) => {
              if (item.href === "/how-it-works") {
                return (
                  <button
                    key={item.href}
                    type="button"
                    onClick={() => {
                      setMobileOpen(false);
                      setHowItWorksOpen(true);
                    }}
                    className="text-left text-white/75 transition hover:text-white"
                  >
                    {item.title}
                  </button>
                );
              }

              if (item.href === "/why-effective") {
                return (
                  <button
                    key={item.href}
                    type="button"
                    onClick={() => {
                      setMobileOpen(false);
                      setWhyOpen(true);
                    }}
                    className="text-left text-white/75 transition hover:text-white"
                  >
                    {item.title}
                  </button>
                );
              }

              if (item.href === "/pricing") {
                return (
                  <button
                    key={item.href}
                    type="button"
                    onClick={openTariffs}
                    className="text-left text-white/75 transition hover:text-white"
                  >
                    {item.title}
                  </button>
                );
              }

              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileOpen(false)}
                  className="text-white/75 transition hover:text-white"
                >
                  {item.title}
                </Link>
              );
            })}

            {/* Личный кабинет в мобильном меню */}
            <div className="my-2 h-px w-full bg-white/10" />

            <button
              type="button"
              onClick={openAccount}
              className="ponglab-button ponglab-button--wide flex w-full items-center justify-start text-left text-lg font-semibold"
            >
              <AnimatedButtonContent>Личный кабинет</AnimatedButtonContent>
            </button>
          </nav>
        </motion.div>
      )}
      </AnimatePresence>

      {/* Модальные окна */}
      <HowItWorksModal
        open={howItWorksOpen}
        onClose={() => setHowItWorksOpen(false)}
      />

      <PersonalAccountModal
        open={accountOpen}
        onClose={() => setAccountOpen(false)}
      />

      <WhyPongLabModal
        open={whyOpen}
        onClose={() => setWhyOpen(false)}
      />

      <TariffsModal
        open={tariffsOpen}
        onClose={() => setTariffsOpen(false)}
      />
    </>
  );
}
