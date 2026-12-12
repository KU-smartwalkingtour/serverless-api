/**
 * 대기질 등급에 맞는 안내 문구. 등급이 없거나 모르는 값이면 '보통' 문구를 준다.
 * @param {number|string|null|undefined} grade
 * @returns {string}
 */
const MODERATE = '보통 수준의 대기질입니다. 민감한 분들은 주의하세요.';

const MESSAGES = {
  1: '좋음 수준의 대기질입니다. 외부활동에 적합합니다.',
  2: MODERATE,
  3: '나쁨 수준의 대기질입니다. 외부활동을 자제하세요.',
  4: '매우 나쁨 수준의 대기질입니다. 외출을 삼가세요.',
  5: '매우 나쁨 수준의 대기질입니다. 외출을 삼가세요.',
};

const airQualityMessage = (grade) => {
  if (!grade) return MODERATE;
  return MESSAGES[parseInt(grade)] || MODERATE;
};

module.exports = { airQualityMessage };
