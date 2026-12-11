# 운영 배포와 롤백

## 운영 배포 흐름

1. `master`에 PR을 머지하면 `deploy.yml`의 `test` job이 `CI` 워크플로를 실행한다.
2. CI가 통과하면 `deploy-dev`가 같은 커밋을 `dev`에 배포하고 스모크 테스트를 실행한다.
3. `deploy-dev`가 성공하면 `deploy-production`은 GitHub의 `production` Environment에서 Required reviewers인 `@seungwoo1209`, `@galgalrobot` 중 한 명의 승인을 기다린다. 승인 규칙은 저장소의 Environment 설정에서 관리한다. [GitHub 배포 환경 설정](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)
4. 승인 후 OIDC로 `prod-deploy` 역할을 사용해 `sst deploy --stage production`을 실행한다. 이어서 쓰기 옵션(`--write`)과 인증 토큰 없이 읽기 전용 스모크를 실행하고, 인증이 필요한 Route에서 `401` 응답을 확인한다.

## 애플리케이션·인프라 롤백

SST v3의 `sst deploy`는 배포 실패 시 이전 버전으로 자동 롤백하지 않는다. 배포 실패 또는 운영 장애가 발생하면 원인 커밋을 `git revert`한 PR을 `master`에 머지해 이전 애플리케이션·인프라 정의를 재배포한다. [SST CLI 문서](https://sst.dev/docs/reference/cli/#deploy)

1. 최신 `master`에서 롤백 브랜치를 만든다. 원인이 머지 커밋이면 첫 번째 부모를 기준으로 되돌린다.

   ```bash
   git revert -m 1 <merge-commit-sha>
   ```

2. 롤백 브랜치를 푸시하고 `master` 대상 PR을 열어 리뷰 후 머지한다. `git push --force`와 `master` 직접 push는 금지한다.
3. 롤백 커밋의 CI, `dev` 자동 배포, 스모크 테스트가 모두 성공했는지 확인한다.
4. 같은 실행의 `production` 배포를 승인하고 Job Summary에서 배포와 읽기 전용 스모크의 성공을 확인한다.

## 데이터 복구

DynamoDB PITR 또는 S3 Versioning으로 운영 데이터를 복구할 때는 운영 리소스와 정합성 확인 절차를 확인한다. [`infra/terraform/prod-data/README.md`](../../infra/terraform/prod-data/README.md)

현재 저장소 런북은 데이터 이관과 정합성 대조를 다룬다. 복원 작업 순서는 AWS 문서를 참조한다. [DynamoDB PITR 복구](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/pointintimerecovery_restores.html), [S3 이전 버전 복구](https://docs.aws.amazon.com/AmazonS3/latest/userguide/RestoringPreviousVersions.html)

## 첫 자동 `production` 배포 성공 후 정리 (#87·#96)

1. 첫 자동 배포와 읽기 전용 스모크가 모두 성공하면 다음 저장소 Secrets를 삭제한다.

   - `AWS_ACCESS_KEY_ID`
   - `AWS_SECRET_ACCESS_KEY`
   - `JWT_SECRET`
   - `EC2_HOST`
   - `EC2_SSH_KEY`
   - `EC2_USER`
   - `DOCKERHUB_TOKEN`
   - `DOCKERHUB_USERNAME`

2. 구 장기 AWS IAM 액세스 키를 비활성화(`Inactive`)한다. 비활성화 상태에서 OIDC 배포와 서비스가 정상 동작함을 확인한 뒤 키를 삭제한다.
3. `package.json`의 로컬 `production`용 `deploy` 및 `destroy` 스크립트는 #96에서 유지 또는 제거 여부를 검토한다.
