"use client";

import { useEffect, useRef } from "react";

type Star = {
  x: number;
  y: number;
  radius: number;
  phase: number;
};

type ShootingStar = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
};

export default function FloatingParticles() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
    let width = 0;
    let height = 0;
    let pixelRatio = 1;
    let stars: Star[] = [];
    let shootingStars: ShootingStar[] = [];
    let animationFrame = 0;
    let lastFrameTime = 0;
    let isRunning = false;

    const resize = () => {
      width = window.innerWidth;
      height = canvas.clientHeight || window.innerHeight;
      pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(width * pixelRatio);
      canvas.height = Math.round(height * pixelRatio);
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

      const count = width < 640 ? 46 : width < 1024 ? 88 : 150;
      stars = Array.from({ length: count }, () => ({
        x: Math.random() * width,
        y: Math.random() * height,
        radius: 0.45 + Math.random() * 0.9,
        phase: Math.random() * Math.PI * 2,
      }));

      shootingStars = [];
      if (motionPreference.matches) drawFrame(0, false);
    };

    const drawFrame = (time: number, animate: boolean) => {
      context.clearRect(0, 0, width, height);

      for (const star of stars) {
        const twinkle = animate ? 0.28 + (Math.sin(time * 0.0015 + star.phase) + 1) * 0.18 : 0.38;
        context.beginPath();
        context.fillStyle = `rgba(186, 164, 255, ${twinkle})`;
        context.shadowBlur = animate ? 5 : 0;
        context.shadowColor = "rgba(155, 124, 255, .55)";
        context.arc(star.x, star.y, star.radius, 0, Math.PI * 2);
        context.fill();
      }
      context.shadowBlur = 0;

      if (!animate) return;

      if (Math.random() < 0.004) {
        const startsAtTop = Math.random() > 0.5;
        shootingStars.push({
          x: startsAtTop ? Math.random() * width : -12,
          y: startsAtTop ? -12 : Math.random() * height * 0.42,
          vx: 4.5 + Math.random() * 3.5,
          vy: 2.5 + Math.random() * 3,
          life: 0,
          maxLife: 48 + Math.random() * 28,
        });
      }

      const elapsedFrames = lastFrameTime ? Math.min((time - lastFrameTime) / 16.67, 2) : 1;
      lastFrameTime = time;
      shootingStars = shootingStars.filter((star) => {
        star.x += star.vx * elapsedFrames;
        star.y += star.vy * elapsedFrames;
        star.life += elapsedFrames;

        const opacity = Math.max(0, 1 - star.life / star.maxLife);
        context.beginPath();
        context.moveTo(star.x, star.y);
        context.lineTo(star.x - star.vx * 8, star.y - star.vy * 8);
        context.strokeStyle = `rgba(225, 214, 255, ${opacity * 0.72})`;
        context.shadowBlur = 9;
        context.shadowColor = "rgba(166, 139, 255, .8)";
        context.lineWidth = 1.4;
        context.stroke();

        return star.life < star.maxLife && star.x < width + 60 && star.y < height + 60;
      });
      context.shadowBlur = 0;
    };

    const animate = (time: number) => {
      if (!isRunning || document.hidden) return;
      drawFrame(time, true);
      animationFrame = requestAnimationFrame(animate);
    };

    const start = () => {
      if (isRunning || motionPreference.matches || document.hidden) return;
      isRunning = true;
      animationFrame = requestAnimationFrame(animate);
    };

    const stop = () => {
      isRunning = false;
      cancelAnimationFrame(animationFrame);
      animationFrame = 0;
    };

    const handleVisibility = () => {
      if (document.hidden) stop();
      else start();
    };

    const handleMotionPreference = () => {
      if (motionPreference.matches) {
        stop();
        drawFrame(0, false);
      } else {
        start();
      }
    };

    resize();
    start();
    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", handleVisibility);
    motionPreference.addEventListener("change", handleMotionPreference);

    return () => {
      stop();
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", handleVisibility);
      motionPreference.removeEventListener("change", handleMotionPreference);
    };
  }, []);

  return <canvas ref={canvasRef} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />;
}
