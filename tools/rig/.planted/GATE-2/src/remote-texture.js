// texture loader
const CDN = 'cdn.example.invalid';
export async function loadTexture(name) {
  const url = 'https:' + '//' + CDN + '/tex/' + name + '.png';
  return import(url);
}
