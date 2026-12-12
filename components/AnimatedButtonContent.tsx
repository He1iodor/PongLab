/*
 * From Uiverse.io by gharsh11032000 - https://uiverse.io/gharsh11032000/loud-chicken-53
 * MIT License, Copyright (c) gharsh11032000 (Harsh Gupta)
 */
import type { ReactNode } from "react";

type AnimatedButtonContentProps = {
  children: ReactNode;
};

export default function AnimatedButtonContent({ children }: AnimatedButtonContentProps) {
  return (
    <>
      <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" className="ponglab-button__arrow ponglab-button__arrow--hover" xmlns="http://www.w3.org/2000/svg">
        <path d="M16.1716 10.9999L10.8076 5.63589L12.2218 4.22168L20 11.9999L12.2218 19.778L10.8076 18.3638L16.1716 12.9999H4V10.9999H16.1716Z" />
      </svg>
      <span className="ponglab-button__label">{children}</span>
      <span aria-hidden="true" className="ponglab-button__circle" />
      <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" className="ponglab-button__arrow ponglab-button__arrow--rest" xmlns="http://www.w3.org/2000/svg">
        <path d="M16.1716 10.9999L10.8076 5.63589L12.2218 4.22168L20 11.9999L12.2218 19.778L10.8076 18.3638L16.1716 12.9999H4V10.9999H16.1716Z" />
      </svg>
    </>
  );
}
