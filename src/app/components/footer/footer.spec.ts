import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { AuthService } from '../../services/auth.service';
import { Footer } from './footer';

describe('Footer', () => {
  it('Mis pedidos está disponible únicamente para clientes', async () => {
    const role = signal<string | null>(null);
    TestBed.configureTestingModule({ imports: [Footer], providers: [provideRouter([]), { provide: AuthService, useValue: { role } }] });
    const fixture = TestBed.createComponent(Footer);
    for (const value of [null,'CLIENT_ROLE','ADMIN_ROLE']) { role.set(value); await fixture.whenStable(); expect(!!fixture.nativeElement.querySelector('a[href="/mis-pedidos"]')).toBe(value === 'CLIENT_ROLE'); }
  });
  it('renders links to existing routes', async () => {
    TestBed.configureTestingModule({ imports: [Footer], providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
    const fixture = TestBed.createComponent(Footer);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelectorAll('a[href]').length).toBeGreaterThan(0);
  });
  it('removes the cart link for administrators and restores it for visitors', async () => {
    const role = signal<string | null>(null);
    TestBed.configureTestingModule({ imports: [Footer], providers: [provideRouter([]), { provide: AuthService, useValue: { role } }] });
    const fixture = TestBed.createComponent(Footer); await fixture.whenStable(); expect(fixture.nativeElement.querySelector('a[href="/carrito"]')).toBeTruthy();
    role.set('ADMIN_ROLE'); await fixture.whenStable(); expect(fixture.nativeElement.querySelector('a[href="/carrito"]')).toBeNull();
    role.set(null); await fixture.whenStable(); expect(fixture.nativeElement.querySelector('a[href="/carrito"]')).toBeTruthy();
  });
});
