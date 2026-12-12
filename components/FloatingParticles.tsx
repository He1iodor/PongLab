"use client";

import { useEffect, useRef } from "react";

type Star = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  phase: number;
  sparkle: boolean;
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
    let launchStartedAt = 0;
    let nextShootingStarAt = 0;
    let isRunning = false;

    const resize = () => {
      width = window.innerWidth;
      height = canvas.clientHeight || window.innerHeight;
      pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(width * pixelRatio);
      canvas.height = Math.round(height * pixelRatio);
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

      const count = width < 640 ? 115 : width < 1024 ? 180 : 260;
      stars = Array.from({ length: count }, () => {
        const angle = Math.random() * Math.PI * 2;
        const speed = 0.12 + Math.random() * 0.38;
        return {
          x: Math.random() * width,
          y: Math.random() * height,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          radius: 0.65 + Math.random() * 1.25,
          phase: Math.random() * Math.PI * 2,
          sparkle: Math.random() > 0.88,
        };
      });

      shootingStars = [];
      lastFrameTime = 0;
      if (motionPreference.matches) drawFrame(0, false);
    };

    const drawFrame = (time: number, animate: boolean) => {
      const elapsedFrames = animate && lastFrameTime
        ? Math.min(Math.max((time - lastFrameTime) / 16.67, 0.5), 2.2)
        : 1;
      if (animate) lastFrameTime = time;

      const launchProgress = animate && launchStartedAt
        ? Math.min((time - launchStartedAt) / 2600, 1)
        : 1;
      const speedBoost = animate ? 1 + 8 * Math.pow(1 - launchProgress, 2) : 0;

      context.clearRect(0, 0, width, height);

      for (const star of stars) {
        if (animate) {
          star.x += star.vx * elapsedFrames * speedBoost;
          star.y += star.vy * elapsedFrames * speedBoost;

          if (star.x < -8) star.x = width + 8;
          else if (star.x > width + 8) star.x = -8;
          if (star.y < -8) star.y = height + 8;
          else if (star.y > height + 8) star.y = -8;
        }

        const twinkle = animate
          ? 0.34 + (Math.sin(time * 0.0045 + star.phase) + 1) * 0.31
          : 0.68;
        context.beginPath();
        context.fillStyle = "rgba(255, 231, 154, " + twinkle.toFixed(3) + ")";
        context.shadowBlur = animate ? 7 + star.radius * 3 : 0;
        context.shadowColor = "rgba(255, 202, 74, 0.92)";
        context.arc(star.x, star.y, star.radius, 0, Math.PI * 2);
        context.fill();

        if (animate && star.sparkle && twinkle > 0.66) {
          const ray = star.radius * 3.5;
          context.beginPath();
          context.moveTo(star.x - ray, star.y);
          context.lineTo(star.x + ray, star.y);
          context.moveTo(star.x, star.y - ray);
          context.lineTo(star.x, star.y + ray);
          context.strokeStyle = "rgba(255, 245, 204, " + (twinkle * 0.82).toFixed(3) + ")";
          context.lineWidth = 0.7;
          context.stroke();
        }
      }
      context.shadowBlur = 0;

      if (!animate) return;

      if (time >= nextShootingStarAt && shootingStars.length < 4) {
        const startsAtTop = Math.random() > 0.5;
        shootingStars.push({
          x: startsAtTop ? Math.random() * width : -16,
          y: startsAtTop ? -16 : Math.random() * height * 0.48,
          vx: 5.5 + Math.random() * 4.5,
          vy: 2.8 + Math.random() * 3.8,
          life: 0,
          maxLife: 54 + Math.random() * 34,
        });
        nextShootingStarAt = time + 420 + Math.random() * 620;
      }

      shootingStars = shootingStars.filter((star) => {
        star.x += star.vx * elapsedFrames;
        star.y += star.vy * elapsedFrames;
        star.life += elapsedFrames;

        const opacity = Math.max(0, 1 - star.life / star.maxLife);
        const tailX = star.x - star.vx * 12;
        const tailY = star.y - star.vy * 12;
        const trail = context.createLinearGradient(star.x, star.y, tailX, tailY);
        trail.addColorStop(0, "rgba(255, 250, 221, " + opacity.toFixed(3) + ")");
        trail.addColorStop(0.28, "rgba(255, 218, 112, " + (opacity * 0.8).toFixed(3) + ")");
        trail.addColorStop(1, "rgba(255, 183, 63, 0)");

        context.beginPath();
        context.moveTo(star.x, star.y);
        context.lineTo(tailX, tailY);
        context.strokeStyle = trail;
        context.shadowBlur = 16;
        context.shadowColor = "rgba(255, 199, 70, 0.94)";
        context.lineWidth = 1.7;
        context.lineCap = "round";
        context.stroke();

        context.beginPath();
        context.fillStyle = "rgba(255, 250, 221, " + opacity.toFixed(3) + ")";
        context.arc(star.x, star.y, 1.5, 0, Math.PI * 2);
        context.fill();

        return star.life < star.maxLife && star.x < width + 80 && star.y < height + 80;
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
      if (!launchStartedAt) launchStartedAt = performance.now();
      if (!nextShootingStarAt) nextShootingStarAt = performance.now() + 180;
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
        launchStartedAt = performance.now();
        nextShootingStarAt = performance.now() + 180;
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
