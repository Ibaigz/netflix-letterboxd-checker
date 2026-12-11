# Librerías de terceros (copias locales, sin CDN)

| Archivo | Proyecto | Versión | Licencia |
|---|---|---|---|
| `gsap.min.js`, `ScrollTrigger.min.js`, `SplitText.min.js` | [GSAP](https://gsap.com) | 3.15.1 | [Standard "no charge" license](https://gsap.com/standard-license) |
| `lenis.min.js`, `lenis.css` | [Lenis](https://github.com/darkroomengineering/lenis) | 1.3.30 | MIT |

Se sirven en local para que la app funcione sin depender de un CDN. Para actualizar:
`npm pack gsap lenis` y copiar los archivos de `dist/`.
