import { attachWorkerPort, createFictionContinuityProjector } from '@cadrat/state';

attachWorkerPort(self, createFictionContinuityProjector());
