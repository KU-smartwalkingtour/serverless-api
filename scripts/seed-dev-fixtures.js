const { parseArgs } = require('node:util');

const LEGACY_BUCKET = 'ku-smartwalkingtour-seoultrail-gpxstorage-bucket';

function readOptions() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      stage: { type: 'string', default: 'dev' },
      'course-table': { type: 'string' },
      'gpx-bucket': { type: 'string' },
      'dry-run': { type: 'boolean' },
      execute: { type: 'boolean' },
    },
  });

  const courseTable = (
    values['course-table'] ?? process.env.COURSE_DATA_TABLE_NAME
  )?.trim();
  const gpxBucket = (values['gpx-bucket'] ?? process.env.GPX_BUCKET_NAME)?.trim();

  if (values.stage !== 'dev') {
    throw new Error('Only the dev stage can be seeded');
  }
  if (!courseTable || !/^ku-swt-dev-[A-Za-z0-9_.-]+$/.test(courseTable)) {
    throw new Error('Set --course-table or COURSE_DATA_TABLE_NAME to a ku-swt-dev- table');
  }
  if (!gpxBucket || gpxBucket.includes('production') || gpxBucket.includes(LEGACY_BUCKET)) {
    throw new Error('Set --gpx-bucket or GPX_BUCKET_NAME to a non-production GPX bucket');
  }
  if (values.execute && values['dry-run']) {
    throw new Error('Choose either --execute or --dry-run');
  }

  return { courseTable, gpxBucket, execute: values.execute };
}

function fixture(number, startLat, endLat) {
  const courseId = `seoultrail_dev_fixture_${number}`;
  return {
    item: {
      course_id: courseId,
      course_name: `개발 테스트 코스 ${number}`,
      provider: 'seoultrail',
      course_length: 0.1,
      course_duration: 5,
      course_difficulty: '하',
      start_lat: startLat,
      start_lon: 127.0,
    },
    key: `gpx_files/${courseId}.gpx`,
    gpx: `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="ku-swt-dev" xmlns="http://www.topografix.com/GPX/1/1">
  <trk><trkseg>
    <trkpt lat="${startLat}" lon="127.0"/>
    <trkpt lat="${endLat}" lon="127.0"/>
  </trkseg></trk>
</gpx>`,
  };
}

async function seed({ courseTable, gpxBucket, execute }) {
  const fixtures = [fixture(1, 37.59, 37.591), fixture(2, 37.592, 37.593)];
  if (!execute) {
    for (const { item, key } of fixtures) {
      console.log(`[dry-run] ${courseTable}/${item.course_id} and s3://${gpxBucket}/${key}`);
    }
    return;
  }

  const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
  const { DynamoDBDocumentClient, PutCommand } = require('@aws-sdk/lib-dynamodb');
  const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');
  const config = { region: 'ap-northeast-2' };
  const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient(config));
  const s3 = new S3Client(config);

  // Upload each GPX before publishing the course that references it.
  for (const { item, key, gpx } of fixtures) {
    await s3.send(new PutObjectCommand({
      Bucket: gpxBucket,
      Key: key,
      Body: gpx,
      ContentType: 'application/gpx+xml',
    }));
    await dynamo.send(new PutCommand({ TableName: courseTable, Item: item }));
    console.log(`Seeded ${item.course_id}`);
  }
}

function main() {
  let options;
  try {
    options = readOptions();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
    return;
  }

  seed(options).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

main();
