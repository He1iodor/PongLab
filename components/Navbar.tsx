"use client";

import Link from "next/link";
import Image from "next/image";
import PersonalAccountModal from "@/components/PersonalAccountModal";
import HowItWorksModal from "@/components/HowItWorksModal";
import WhyPongLabModal from "@/components/WhyPongLabModal";
import TariffsModal from "@/components/tariffs/TariffsModal";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Menu, X } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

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
  const menuPanelRef = useRef<HTMLDivElement | null>(null);
  const closeMenuRef = useRef<HTMLButtonElement | null>(null);
  const focusBeforeMenuRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const handler = () => setScrolled(window.scrollY > 24);

    handler();
    window.addEventListener("scroll", handler, { passive: true });
    return () => window.removeEventListener("scroll", handler);
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;

    const previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    focusBeforeMenuRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    closeMenuRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMobileOpen(false);
        return;
      }

      if (event.key !== "Tab") return;
      const focusable = menuPanelRef.current?.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (!focusable?.length) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousBodyOverflow;
      focusBeforeMenuRef.current?.focus();
    };
  }, [mobileOpen]);

  const openAccount = () => {
    setMobileOpen(false);
    setAccountOpen(true);
  };


  const openNavItem = (href: string) => {
    setMobileOpen(false);
    if (href === "/how-it-works") setHowItWorksOpen(true);
    if (href === "/why-effective") setWhyOpen(true);
    if (href === "/pricing") setTariffsOpen(true);
  };

  const renderNavItem = (item: (typeof navItems)[number], mobile = false) => {
    const className = mobile ? "studio-mobile-menu__link" : "studio-nav__link";

    if (["/how-it-works", "/why-effective", "/pricing"].includes(item.href)) {
      return (
        <button
          key={item.href}
          type="button"
          onClick={() => openNavItem(item.href)}
          className={className}
          aria-haspopup="dialog"
        >
          <span>{item.title}</span>
          <ArrowUpRight size={14} strokeWidth={1.6} aria-hidden="true" />
        </button>
      );
    }

    return (
      <Link
        key={item.href}
        href={item.href}
        onClick={() => setMobileOpen(false)}
        className={className}
      >
        <span>{item.title}</span>
        {mobile ? <ArrowUpRight size={14} strokeWidth={1.6} aria-hidden="true" /> : null}
      </Link>
    );
  };

  return (
    <>
      <motion.header
        initial={prefersReducedMotion ? false : { opacity: 1, y: -14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: prefersReducedMotion ? 0 : 0.6, ease: [0.22, 1, 0.36, 1] }}
        className="studio-nav"
      >
        <div className={`studio-nav__inner${scrolled ? " is-scrolled" : ""}`}>
          <Link href="/" aria-label="PongLab — главная" className="studio-nav__brand">
            <Image
              src="/logotext.png"
              alt="PongLab"
              width={200}
              height={60}
              priority
              className="studio-nav__logo"
            />
          </Link>

          <nav className="studio-nav__links" aria-label="Основная навигация">
            {navItems.map((item) => renderNavItem(item))}
          </nav>

          <div className="studio-nav__actions">
            <div className="studio-nav__status">
              <span aria-hidden="true" />
              Система онлайн
            </div>
            <button type="button" onClick={openAccount} className="studio-nav__account">
              Личный кабинет
              <ArrowUpRight size={15} strokeWidth={1.6} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="studio-nav__toggle"
              onClick={() => setMobileOpen(true)}
              aria-label="Открыть меню"
              aria-expanded={mobileOpen}
              aria-controls={mobileOpen ? "studio-mobile-navigation" : undefined}
            >
              <Menu size={21} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        </div>
      </motion.header>

      <AnimatePresence>
        {mobileOpen ? (
          <motion.div
            key="studio-mobile-navigation"
            className="studio-mobile-menu"
            initial={prefersReducedMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReducedMotion ? 0 : 0.2 }}
            onClick={() => setMobileOpen(false)}
          >
            <motion.div
              id="studio-mobile-navigation"
              ref={menuPanelRef}
              role="dialog"
              aria-modal="true"
              aria-label="Навигация PongLab"
              className="studio-mobile-menu__panel"
              initial={prefersReducedMotion ? false : { opacity: 0, x: 22 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 18 }}
              transition={{ duration: prefersReducedMotion ? 0 : 0.32, ease: [0.22, 1, 0.36, 1] }}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="studio-mobile-menu__head">
                <Link href="/" aria-label="PongLab — главная" onClick={() => setMobileOpen(false)}>
                  <Image src="/logotext.png" alt="PongLab" width={200} height={60} className="studio-nav__logo" />
                </Link>
                <button
                  type="button"
                  onClick={() => setMobileOpen(false)}
                  className="studio-nav__toggle"
                  aria-label="Закрыть меню"
                  ref={closeMenuRef}
                >
                  <X size={20} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </div>

              <div className="studio-mobile-menu__eyebrow">PongLab / Навигация</div>
              <nav className="studio-mobile-menu__links" aria-label="Мобильная навигация">
                {navItems.map((item) => renderNavItem(item, true))}
              </nav>
              <button type="button" onClick={openAccount} className="studio-mobile-menu__account">
                Личный кабинет
                <ArrowUpRight size={17} strokeWidth={1.6} aria-hidden="true" />
              </button>
              <div className="studio-mobile-menu__foot">
                <span className="studio-nav__status"><i aria-hidden="true" />Система онлайн</span>
                <span>Настольный теннис с роботом-тренажёром</span>
              </div>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <HowItWorksModal open={howItWorksOpen} onClose={() => setHowItWorksOpen(false)} />
      <PersonalAccountModal open={accountOpen} onClose={() => setAccountOpen(false)} />
      <WhyPongLabModal open={whyOpen} onClose={() => setWhyOpen(false)} />
      <TariffsModal open={tariffsOpen} onClose={() => setTariffsOpen(false)} />
    </>
  );
}
