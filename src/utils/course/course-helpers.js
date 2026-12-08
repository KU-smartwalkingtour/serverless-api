const formatDuration = (minutes) => {
  if (minutes === null || minutes === undefined) {
    return '';
  }
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  let result = '';
  if (hours > 0) {
    result += `${hours}시간 `;
  }
  if (remainingMinutes > 0) {
    result += `${remainingMinutes}분`;
  }
  return result.trim();
};

const mapDifficulty = (difficulty) => {
  switch (difficulty) {
    case '하':
      return '쉬움';
    case '중':
      return '보통';
    case '상':
      return '어려움';
    default:
      return '';
  }
};

module.exports = {
  formatDuration,
  mapDifficulty,
};
